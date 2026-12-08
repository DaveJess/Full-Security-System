import "dotenv/config";
import crypto from "crypto";
/* One-command end-to-end check of Modules 1-4. Usage: npm run smoke  (API must be running) */
const BASE = process.env.API_BASE ?? "http://localhost:4000/api/v1";
let failed = 0;
let TOKEN = "";
const authHeader = (): Record<string, string> => (TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {});

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...authHeader() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return JSON.parse(text) as T;
}

function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
}

async function vmsFlow(): Promise<void> {
  console.log("\n— Module 1: VMS & biometrics —");
  const nin = "12345678901";
  const booking = await call("POST", "/vms/bookings", {
    fullName: "Dayo Visitor", phone: "08012345678", nin, hostStaffId: "S1", hostName: "Mrs Bello",
    facilityCode: "LAGOS", allowedZones: ["LAGOS-WH"], purpose: "Maintenance", slotTime: new Date().toISOString(),
  });
  check("booking created as PENDING_APPROVAL", booking.status === "PENDING_APPROVAL", booking);

  const gateBefore = await call("POST", "/vms/gate/verify", { bookingRef: booking.bookingRef, nin, liveImageBase64: "demo:dayo", zoneCode: "LAGOS-GATE" });
  check("gate denies un-approved booking", gateBefore.cleared === false, gateBefore);

  await call("POST", `/vms/approve/${booking.approvalToken}`, { decision: "approve" });
  const gate = await call("POST", "/vms/gate/verify", { bookingRef: booking.bookingRef, nin, liveImageBase64: "demo:dayo", zoneCode: "LAGOS-GATE" });
  check("gate clears approved visitor", gate.cleared === true, gate);
  console.log(`      via ${gate.via} in ${gate.latencyMs} ms (first run = VERIFIED_NIMC, later runs = MATCH_LOCAL)`);

  const prod = await call("POST", "/vms/checkpoint/scan", { zoneCode: "LAGOS-PROD", direction: "ENTRY", liveImageBase64: "demo:dayo" });
  check("restricted zone denied", prod.granted === false && prod.reason === "ZONE_NOT_PERMITTED", prod);
  const wh = await call("POST", "/vms/checkpoint/scan", { zoneCode: "LAGOS-WH", direction: "ENTRY", liveImageBase64: "demo:dayo" });
  check("permitted zone granted", wh.granted === true, wh);
  const stranger = await call("POST", "/vms/checkpoint/scan", { zoneCode: "LAGOS-WH", direction: "ENTRY", liveImageBase64: "demo:stranger" });
  check("unknown face denied", stranger.granted === false, stranger);
}

async function atcFlow(): Promise<void> {
  console.log("\n— Module 3: ATC queue & MD reordering —");
  await call("PUT", "/atc/bays", { facilityCode: "LAGOS", productType: "PKC", maxConcurrent: 1 });
  await call("PUT", "/atc/config", {
    storageModeActive: true, spotSupplierWeight: 80, contractSupplierWeight: 60, depotWeight: 20,
    slotGraceMinutes: 15, autoReorderEnabled: true, updatedBy: "smoke-test",
  });
  const sc = await call("POST", "/atc/demo/delayed-scenario", { facilityCode: "LAGOS", productType: "PKC" });
  const find = async (id: string) => (await call<any[]>("GET", "/atc/queue?facility=LAGOS")).find((t) => t.id === id);

  let delayed = await find(sc.delayedTruckId);
  let ready = await find(sc.readyTruckId);
  check("delayed slot-holder flagged and held RED", delayed?.isDelayedReordered === true && delayed?.signalState === "RED" && delayed?.status === "DELAYED_EN_ROUTE", delayed);
  check("ready truck at staging promoted to GREEN", ready?.signalState === "GREEN", ready);

  await call("POST", `/atc/trucks/${sc.delayedTruckId}/check-in`, {});
  delayed = await find(sc.delayedTruckId);
  check("delayed truck arrives -> AMBER buffer, keeps re-insertion flag (bay full)", delayed?.signalState === "AMBER" && delayed?.isDelayedReordered === true, delayed);

  await call("POST", `/atc/trucks/${sc.readyTruckId}/complete`, {});
  delayed = await find(sc.delayedTruckId);
  check("bay frees -> delayed truck is first to GREEN (not sent to back)", delayed?.signalState === "GREEN", delayed);

  await call("POST", `/atc/trucks/${sc.delayedTruckId}/complete`, {});
  await call("PUT", "/atc/bays", { facilityCode: "LAGOS", productType: "PKC", maxConcurrent: 3 });
}


async function signedPost(path: string, payload: unknown, tamper = false): Promise<{ status: number; json: any }> {
  const body = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", process.env.EDGE_SECRET_KEY ?? "").update(body).digest("hex");
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Edge-Signature": tamper ? sig.replace(/.$/, "0") : sig },
    body,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function newClearedTruck(declaredKg: number): Promise<{ id: string; plate: string }> {
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const c = await call("POST", "/atc/consignments", {
    reference: `SMK-${tag}`, supplierName: "Smoke Supplier", supplierTier: "CONTRACT_SUPPLIER", productType: "SHEA_BUTTER",
    declaredKg, facilityCode: "IBADAN1",
    trucks: [{ plateNumber: `SMK-${tag}`, driverName: "Test Driver", driverPhone: "08000000000", scheduledSlotTime: new Date().toISOString() }],
  });
  const t = c.trucks[0];
  const checked = await call("POST", `/atc/trucks/${t.id}/check-in`, {});
  if (checked.signalState !== "GREEN") throw new Error(`expected GREEN truck, got ${checked.signalState}`);
  return { id: t.id, plate: t.plateNumber };
}

async function weighbridgeFlow(): Promise<void> {
  console.log("\n— Module 4: tamper-proof weighbridge —");
  await call("PUT", "/atc/bays", { facilityCode: "IBADAN1", productType: "SHEA_BUTTER", maxConcurrent: 5 });
  const reading = (plate: string, kg: number) => ({
    readingId: crypto.randomUUID(), deviceId: "SMOKE-WB", facilityCode: "IBADAN1", weightKg: kg,
    capturedAt: new Date().toISOString(), plateNumber: plate, snapshotUrl: "snapshot://smoke",
  });

  const t1 = await newClearedTruck(30000);
  const unsigned = await fetch(`${BASE}/weighbridge/readings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(reading(t1.plate, 45000)) });
  check("unsigned reading rejected 401", unsigned.status === 401, unsigned.status);
  const tampered = await signedPost("/weighbridge/readings", reading(t1.plate, 45000), true);
  check("tampered signature rejected 401", tampered.status === 401, tampered);

  const p1 = await signedPost("/weighbridge/readings", reading(t1.plate, 45000));
  check("signed gross pass accepted", p1.status === 201 && p1.json.passType === "GROSS", p1);
  const p2 = await signedPost("/weighbridge/readings", reading(t1.plate, 15000));
  check("tare pass -> net 30,000 kg, 0% variance, not flagged", p2.status === 201 && p2.json.netWeightKg === 30000 && p2.json.isFlagged === false, p2);

  const t2 = await newClearedTruck(30000);
  await signedPost("/weighbridge/readings", reading(t2.plate, 46000));
  const q2 = await signedPost("/weighbridge/readings", reading(t2.plate, 15000));
  check("31,000 kg net vs 30,000 declared -> VARIANCE_ALERT", q2.json.isFlagged === true && q2.json.flagReasons?.includes("VARIANCE_ALERT"), q2);

  const records = await call<any[]>("GET", "/weighbridge/records");
  const rec = records.find((r) => r.ticketNumber === q2.json.ticketNumber && r.passSequence === "SECOND_PASS");
  const newKg = 14000;
  const sig = crypto.createHmac("sha256", process.env.JWT_SECRET ?? "").update(`${rec.id}|${newKg}|SUP-01`).digest("hex");
  const ov = await call("POST", "/weighbridge/override", { recordId: rec.id, newWeightKg: newKg, reason: "Smoke test recalibration", supervisorId: "SUP-01", supervisorSignature: sig });
  check("supervisor override accepted and flagged", ov.isFlagged === true, ov);
  const audits = await call<any[]>("GET", "/weighbridge/overrides");
  check("override written to audit trail", audits.some((a) => a.weighbridgeRecordId === rec.id), audits.length);
}

async function sitrepFlow(): Promise<void> {
  console.log("\n— Module 4: SITREP Stop Work —");
  const bad = await fetch(`${BASE}/sitrep`, { method: "PUT", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ departmentName: "Conveyor System", status: "STOP_WORK", updatedBy: "sup" }) });
  check("STOP_WORK without reason rejected 400", bad.status === 400, bad.status);

  const stop = await call("PUT", "/sitrep", {
    departmentName: "Conveyor System", status: "STOP_WORK", reasonCode: "CONVEYOR_BREAKDOWN",
    estimatedResumeAt: new Date(Date.now() + 2 * 3600_000).toISOString(), updatedBy: "supervisor-1", facilityCode: "IBADAN1", affectedProducts: ["SHEA_BUTTER"],
  });
  check("stop work applied, propagation < 5 s", stop.summary.productionStatus === "STOP_WORK" && stop.propagationMs < 5000, stop.propagationMs);

  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const c = await call("POST", "/atc/consignments", {
    reference: `HALT-${tag}`, supplierName: "Smoke Supplier", supplierTier: "SPOT_SUPPLIER", productType: "SHEA_BUTTER", declaredKg: 20000, facilityCode: "IBADAN1",
    trucks: [{ plateNumber: `HLT-${tag}`, driverName: "Test", driverPhone: "08000000001", scheduledSlotTime: new Date().toISOString() }],
  });
  const during = await call("POST", `/atc/trucks/${c.trucks[0].id}/check-in`, {});
  check("arriving truck held RED during stop work", during.signalState === "RED", during);

  await call("PUT", "/sitrep", { departmentName: "Conveyor System", status: "OPERATIONAL", updatedBy: "supervisor-1" });
  const queue = await call<any[]>("GET", "/atc/queue?facility=IBADAN1");
  const after = queue.find((t) => t.id === c.trucks[0].id);
  check("resume work -> truck turns GREEN", after?.signalState === "GREEN", after);
  await call("POST", `/atc/trucks/${c.trucks[0].id}/complete`, {});
}

async function statusOf(method: string, path: string, body: unknown): Promise<number> {
  const res = await fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify(body) });
  return res.status;
}

async function securityFlow(): Promise<void> {
  console.log("\n— Module 2: guard audit & fence-tripping —");
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const vendor = `Smoke Vendor ${tag}`;
  const post = await call("POST", "/security/posts", { code: `P-SMK-${tag}`, name: "Smoke Post", facilityCode: "LAGOS", lat: 6.6018, lng: 3.3515, radiusM: 50, nfcTagId: `NFC-${tag}` });
  await call("POST", "/security/guards", { guardCode: `SMK-${tag}`, fullName: "Smoke Guard", vendorName: vendor, biometricToken: `tok-${tag}`, assignedPostCode: post.code });
  const g = { guardCode: `SMK-${tag}`, biometricToken: `tok-${tag}` };

  check("wrong biometric rejected 401", (await statusOf("POST", "/security/clock-in", { guardCode: g.guardCode, biometricToken: "wrong-token" })) === 401);
  check("guard clock-in with biometric", (await statusOf("POST", "/security/clock-in", g)) === 201);
  check("wrong NFC tag rejected 403", (await statusOf("POST", "/security/post-checkin", { ...g, postCode: post.code, method: "NFC", nfcTagId: "NFC-FAKE" })) === 403);
  check("correct NFC check-in accepted", (await statusOf("POST", "/security/post-checkin", { ...g, postCode: post.code, method: "NFC", nfcTagId: `NFC-${tag}` })) === 200);
  check("GPS outside geofence rejected 403", (await statusOf("POST", "/security/post-checkin", { ...g, postCode: post.code, method: "GEO", lat: 6.7, lng: 3.5 })) === 403);
  check("GPS inside geofence accepted", (await statusOf("POST", "/security/post-checkin", { ...g, postCode: post.code, method: "GEO", lat: 6.6018, lng: 3.3515 })) === 200);

  await call("PUT", "/security/billing", { vendorName: vendor, billedCount: 3, ratePerGuardNgn: 10000 });
  const rec = (await call<any[]>("GET", "/security/reconciliation")).find((r) => r.vendorName === vendor);
  check("invoice audit: billed 3 vs verified 1 -> overbilled NGN 20,000", rec?.billedCount === 3 && rec?.verifiedCount === 1 && rec?.overbillingNgn === 20000, rec);
  await call("POST", "/security/clock-out", g);

  const sensor = { sectorCode: "LAGOS-PERIM-N", sensorType: "FENCE_TRIPPING", severity: 4, detectedAt: new Date().toISOString() };
  const unsigned = await statusOf("POST", "/perimeter/fence-tripping", sensor);
  check("unsigned fence event rejected 401", unsigned === 401, unsigned);
  const fence = await signedPost("/perimeter/fence-tripping", sensor);
  check("signed fence event -> ACTIVE alert + PTZ preset, < 10 s", fence.status === 201 && fence.json.event?.status === "ACTIVE" && fence.json.ptz?.preset === "PRESET-LAGOS-PERIM-N" && fence.json.responseMs < 10000, fence);
  const resolved = await call("PATCH", `/perimeter/events/${fence.json.event.id}`, { status: "RESOLVED" });
  check("alert can be resolved", resolved.status === "RESOLVED", resolved);
}

async function authFlow(): Promise<void> {
  console.log("\n— Login & roles —");
  const status = await call("GET", "/auth/status");
  console.log(`      demoOpen=${status.demoOpen}`);
  check("wrong password rejected 401", (await statusOf("POST", "/auth/login", { email: "md@iilpsp.demo", password: "nope" })) === 401);
  const login = await call("POST", "/auth/login", { email: "md@iilpsp.demo", password: "Demo@12345" });
  check("MD can sign in and receives a token", !!login.token && login.user.role === "MD", login);
  const me = await fetch(`${BASE}/auth/me`, { headers: { Authorization: `Bearer ${login.token}` } });
  check("token identifies the user", me.status === 200, me.status);
  if (!status.demoOpen) {
    const noToken = await fetch(`${BASE}/atc/queue`);
    check("no token -> 401", noToken.status === 401, noToken.status);
    const gate = await call("POST", "/auth/login", { email: "gate@iilpsp.demo", password: "Demo@12345" });
    const h = { "Content-Type": "application/json", Authorization: `Bearer ${gate.token}` };
    const cfg = await fetch(`${BASE}/atc/config`, { method: "PUT", headers: h, body: JSON.stringify({ slotGraceMinutes: 15 }) });
    check("gate security cannot change the MD algorithm (403)", cfg.status === 403, cfg.status);
    const sec = await fetch(`${BASE}/security/guards`, { headers: h });
    check("gate security cannot open the guard audit (403)", sec.status === 403, sec.status);
    const alerts = await fetch(`${BASE}/alerts/summary`, { headers: h });
    check("every signed-in role can read alerts", alerts.status === 200, alerts.status);
    const users = await fetch(`${BASE}/users`, { headers: { Authorization: `Bearer ${login.token}` } });
    check("MD cannot manage users (admin only, 403)", users.status === 403, users.status);
    const list = await call<any[]>("GET", "/users");
    check("admin can list users", list.length >= 7, list.length);
  }
}

(async () => {
  const health = await call("GET", "/health");
  check("API healthy and DB reachable", health.status === "ok", health);
  const adminLogin = await call("POST", "/auth/login", { email: "admin@iilpsp.demo", password: "Demo@12345" });
  TOKEN = adminLogin.token;
  await vmsFlow();
  await atcFlow();
  await weighbridgeFlow();
  await sitrepFlow();
  await securityFlow();
  await authFlow();
  console.log(failed === 0 ? "\nALL CHECKS PASSED" : `\n${failed} CHECK(S) FAILED`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => {
  console.error("\nSmoke test crashed:", e.message);
  process.exit(1);
});
