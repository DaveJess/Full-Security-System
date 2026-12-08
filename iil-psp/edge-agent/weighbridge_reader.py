#!/usr/bin/env python3
"""
IIL-PSP weighbridge edge daemon.

Reads a digital load-cell indicator (simulator, RS232/RS485 serial, or Modbus TCP) at 5 Hz, waits for the
weight to stabilise (max-min <= 5 kg over 5 s while above 1,500 kg), locks it, optionally grabs a camera
snapshot, signs the JSON body with HMAC-SHA256 and POSTs it to /api/v1/weighbridge/readings.
If the network drops, readings go into an encrypted SQLite outbox and are re-sent automatically.

Examples
  python weighbridge_reader.py --source sim --plate LSR123AA
  python weighbridge_reader.py --source serial --port COM3 --baud 9600
  python weighbridge_reader.py --source modbus --host 192.168.1.50 --register 0
Config via env: API_URL, EDGE_SECRET_KEY, DEVICE_ID, FACILITY_CODE
"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import random
import re
import sqlite3
import statistics
import sys
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Optional

import requests
from cryptography.fernet import Fernet

SAMPLE_HZ = 5
STABLE_SECONDS = 5
STABLE_TOLERANCE_KG = 5.0
PRESENCE_KG = 1500.0
EMPTY_KG = 500.0


def sign(body: bytes, secret: str) -> str:
    return hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


# ───────────── Scale sources ─────────────

class SimulatedScale:
    """Alternates gross/tare 'trucks': idle -> ramp with overshoot -> settle -> hold -> leave."""

    def __init__(self, targets):
        self.targets = targets
        self.cycle = 0
        self.t0 = time.time()
        self.phase = "idle"

    def read(self) -> float:
        t = time.time() - self.t0
        target = self.targets[self.cycle % len(self.targets)]
        if self.phase == "idle":
            if t > 4:
                self._go("approach")
            return random.uniform(0, 15)
        if self.phase == "approach":  # 6 s ramp, damped oscillation around the target
            p = min(t / 6.0, 1.0)
            wobble = (1 - p) * 0.08 * target * random.uniform(-1, 1)
            if p >= 1.0:
                self._go("hold")
            return max(0.0, target * p + wobble)
        if self.phase == "hold":  # 14 s on the scale with +-1.5 kg noise (stabilises after ~5 s of this)
            if t > 14:
                self._go("leave")
            return target + random.uniform(-1.5, 1.5)
        if self.phase == "leave":  # 3 s ramp down
            p = min(t / 3.0, 1.0)
            if p >= 1.0:
                self.cycle += 1
                self._go("idle")
            return target * (1 - p)
        return 0.0

    def _go(self, phase: str):
        self.phase = phase
        self.t0 = time.time()


class SerialScale:
    NUM = re.compile(r"[-+]?\d+(?:\.\d+)?")

    def __init__(self, port: str, baud: int):
        import serial  # pyserial
        self.ser = serial.Serial(port, baudrate=baud, timeout=1)
        self.last = 0.0

    def read(self) -> float:
        line = self.ser.readline().decode(errors="ignore")
        m = self.NUM.search(line)
        if m:
            self.last = max(0.0, float(m.group()))
        return self.last


class ModbusScale:
    def __init__(self, host: str, port: int, register: int, unit: int):
        from pymodbus.client import ModbusTcpClient
        self.client = ModbusTcpClient(host, port=port)
        self.register, self.unit = register, unit

    def read(self) -> float:
        try:
            rr = self.client.read_holding_registers(self.register, count=2, slave=self.unit)
        except TypeError:  # newer pymodbus renamed the keyword
            rr = self.client.read_holding_registers(self.register, count=2, device_id=self.unit)
        if rr.isError():
            raise IOError("Modbus read failed")
        return float((rr.registers[0] << 16) | rr.registers[1])


# ───────────── Encrypted store-and-forward outbox ─────────────

class Outbox:
    def __init__(self, path: str, secret: str):
        self.db = sqlite3.connect(path)
        self.db.execute("CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, blob BLOB NOT NULL)")
        self.db.commit()
        self.fernet = Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest()))

    def add(self, body: bytes, signature: str):
        blob = self.fernet.encrypt(json.dumps({"body": body.decode(), "sig": signature}).encode())
        self.db.execute("INSERT INTO outbox (blob) VALUES (?)", (blob,))
        self.db.commit()

    def pending(self):
        for row_id, blob in self.db.execute("SELECT id, blob FROM outbox ORDER BY id").fetchall():
            item = json.loads(self.fernet.decrypt(blob))
            yield row_id, item["body"].encode(), item["sig"]

    def remove(self, row_id: int):
        self.db.execute("DELETE FROM outbox WHERE id = ?", (row_id,))
        self.db.commit()


def post(api_url: str, body: bytes, signature: str) -> str:
    """Returns 'ok', 'drop' (server rejected it, do not retry) or 'retry' (network/5xx)."""
    try:
        r = requests.post(
            f"{api_url}/weighbridge/readings",
            data=body,  # exact bytes that were signed
            headers={"Content-Type": "application/json", "X-Edge-Signature": signature},
            timeout=5,
        )
    except requests.RequestException:
        return "retry"
    if r.status_code < 300:
        print(f"  -> accepted: {r.text}")
        return "ok"
    if r.status_code >= 500:
        return "retry"
    print(f"  -> REJECTED {r.status_code}: {r.text}")
    return "drop"


def flush(outbox: Outbox, api_url: str):
    for row_id, body, sig in outbox.pending():
        result = post(api_url, body, sig)
        if result == "retry":
            return
        outbox.remove(row_id)


def snapshot(camera_url: Optional[str], reading_id: str) -> str:
    if not camera_url:
        return "snapshot://simulated/" + reading_id
    os.makedirs("snapshots", exist_ok=True)
    path = os.path.join("snapshots", f"{reading_id}.jpg")
    try:
        img = requests.get(camera_url, timeout=5)
        img.raise_for_status()
        with open(path, "wb") as f:
            f.write(img.content)
        return path
    except requests.RequestException as e:
        print(f"  camera snapshot failed: {e}")
        return "snapshot://unavailable"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", choices=["sim", "serial", "modbus"], default="sim")
    ap.add_argument("--port", default="COM3")
    ap.add_argument("--baud", type=int, default=9600)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--modbus-port", type=int, default=502)
    ap.add_argument("--register", type=int, default=0)
    ap.add_argument("--unit", type=int, default=1)
    ap.add_argument("--targets", default="45000,15000", help="sim: comma list of weights to cycle (gross,tare)")
    ap.add_argument("--plate", default=None, help="ANPR plate (sim: fixed plate to send)")
    ap.add_argument("--camera-url", default=None, help="HTTP snapshot URL of the IP camera")
    args = ap.parse_args()

    api_url = os.getenv("API_URL", "http://localhost:4000/api/v1")
    secret = os.getenv("EDGE_SECRET_KEY")
    if not secret:
        sys.exit("EDGE_SECRET_KEY is not set (must equal the API's EDGE_SECRET_KEY)")
    device_id = os.getenv("DEVICE_ID", "WB-LAGOS-01")
    facility = os.getenv("FACILITY_CODE", "LAGOS")

    if args.source == "sim":
        scale = SimulatedScale([float(x) for x in args.targets.split(",")])
    elif args.source == "serial":
        scale = SerialScale(args.port, args.baud)
    else:
        scale = ModbusScale(args.host, args.modbus_port, args.register, args.unit)

    outbox = Outbox("edge_outbox.sqlite", secret)
    window = deque(maxlen=SAMPLE_HZ * STABLE_SECONDS)
    armed = True
    last_flush = 0.0
    print(f"[{device_id}] {facility} reading {args.source} @ {SAMPLE_HZ} Hz -> {api_url}")

    while True:
        try:
            w = scale.read()
        except Exception as e:
            print(f"scale read error: {e}")
            time.sleep(1)
            continue
        window.append(w)

        if time.time() - last_flush > 5:
            flush(outbox, api_url)
            last_flush = time.time()

        if w < EMPTY_KG:
            armed = True
            window.clear()
        elif armed and len(window) == window.maxlen and min(window) > PRESENCE_KG and (max(window) - min(window)) <= STABLE_TOLERANCE_KG:
            locked = round(statistics.fmean(window), 1)
            reading_id = str(uuid.uuid4())
            payload = {
                "readingId": reading_id,
                "deviceId": device_id,
                "facilityCode": facility,
                "weightKg": locked,
                "capturedAt": now_iso(),
                "snapshotUrl": snapshot(args.camera_url, reading_id),
            }
            if args.plate:
                payload["plateNumber"] = args.plate
            body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
            sig = sign(body, secret)
            print(f"LOCKED {locked} kg (reading {reading_id[:8]})")
            outbox.add(body, sig)  # always buffer first, then flush: nothing is lost on a crash
            flush(outbox, api_url)
            armed = False
            window.clear()

        time.sleep(1.0 / SAMPLE_HZ)


if __name__ == "__main__":
    main()
