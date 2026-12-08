#!/usr/bin/env python3
"""
Perimeter fence-tripping sensor simulator. Sends HMAC-signed events to POST /api/v1/perimeter/fence-tripping.
Usage: python fence_sensor_simulator.py [--sector LAGOS-PERIM-N] [--every 20] [--once]
Env: API_URL, EDGE_SECRET_KEY
"""
import argparse
import hashlib
import hmac
import json
import os
import random
import sys
import time
from datetime import datetime, timezone

import requests

SECTORS = ["LAGOS-PERIM-N", "LAGOS-PERIM-S", "LAGOS-PERIM-E", "LAGOS-PERIM-W"]
TYPES = ["FENCE_TRIPPING", "VIBRATION", "TAUT_WIRE", "OPTICAL"]


def send(api_url: str, secret: str, sector: str) -> None:
    payload = {
        "sectorCode": sector,
        "sensorType": random.choice(TYPES),
        "severity": random.randint(2, 5),
        "detectedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
    sig = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    try:
        r = requests.post(f"{api_url}/perimeter/fence-tripping", data=body, headers={"Content-Type": "application/json", "X-Edge-Signature": sig}, timeout=5)
        print(f"{sector} {payload['sensorType']} -> {r.status_code} {r.text[:160]}")
    except requests.RequestException as e:
        print(f"send failed: {e}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sector", default=None)
    ap.add_argument("--every", type=float, default=20.0, help="seconds between random events")
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    secret = os.getenv("EDGE_SECRET_KEY")
    if not secret:
        sys.exit("EDGE_SECRET_KEY is not set")
    api_url = os.getenv("API_URL", "http://localhost:4000/api/v1")
    while True:
        send(api_url, secret, a.sector or random.choice(SECTORS))
        if a.once:
            return
        time.sleep(a.every)


if __name__ == "__main__":
    main()
