import { get, post, put } from "./api";

export const PRODUCTS = ["OIL", "GRAINS", "SHEA_BUTTER", "PKC", "POULTRY_FISH"] as const;
export const TIERS = ["INTERNAL_DEPOT", "CONTRACT_SUPPLIER", "SPOT_SUPPLIER"] as const;
export const FACILITIES = ["LAGOS", "IBADAN1", "IBADAN2"] as const;
export const ZONES = ["LAGOS-GATE", "LAGOS-WH", "LAGOS-PROD", "LAGOS-LOCKER"] as const;
export const SECTORS = ["LAGOS-PERIM-N", "LAGOS-PERIM-S", "LAGOS-PERIM-E", "LAGOS-PERIM-W"] as const;

export const DEMO_CONTRACTORS = [
  { ref: "SEED-EMEKA", key: "emeka", name: "Emeka Nwosu", nin: "10000000001" },
  { ref: "SEED-FUNKE", key: "funke", name: "Funke Adeyemi", nin: "10000000002" },
  { ref: "SEED-IBRAHIM", key: "ibrahim", name: "Ibrahim Sani", nin: "10000000003" },
  { ref: "SEED-NGOZI", key: "ngozi", name: "Ngozi Eze", nin: "10000000004" },
  { ref: "SEED-TUNDE", key: "tunde", name: "Tunde Bakare", nin: "10000000005" },
] as const;

export const naira = (n: number) => `₦${Math.round(n).toLocaleString("en-NG")}`;
export const kg = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n).toLocaleString("en-NG")} kg`);
export const hhmm = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" }) : "—");
export const minsAgo = (d: string | Date | null | undefined) => (d ? Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000)) : 0);

let lastDelayed: string | null = null;
let lastReady: string | null = null;

/** Every stakeholder demo button. Each returns a one-line explanation of what just happened. */
export const demoActions = {
  async delayedTruck(): Promise<string> {
    const r = await post("/atc/demo/delayed-scenario", { facilityCode: "LAGOS", productType: "GRAINS" });
    lastDelayed = r.delayedTruckId;
    lastReady = r.readyTruckId;
    return "Created a delayed slot-holder (held RED) and a ready truck at the staging yard (promoted to GREEN). Next: “Delayed truck arrives”.";
  },
  async delayedArrives(): Promise<string> {
    if (!lastDelayed) throw new Error("Run “Simulate Delayed Truck Arrival” first.");
    const t = await post(`/atc/trucks/${lastDelayed}/check-in`);
    lastDelayed = null;
    return `Delayed truck arrived and is now ${t.signalState} (bay full means AMBER buffer). It keeps its priority and is not sent to the back. Next: “Free the bay”.`;
  },
  async freeBay(): Promise<string> {
    if (!lastReady) throw new Error("Nothing to free. Run the delayed-truck scenario first.");
    await post(`/atc/trucks/${lastReady}/complete`);
    lastReady = null;
    return "Ready truck completed, bay freed. The previously delayed truck should now be first to turn GREEN.";
  },
  async breach(sector?: string): Promise<string> {
    const s = sector ?? SECTORS[Math.floor(Math.random() * SECTORS.length)];
    const r = await post("/perimeter/demo/breach", { sectorCode: s });
    return `Fence breach in ${s}: alert raised and ${r.ptz.camera} slewed to ${r.ptz.preset} in ${r.responseMs} ms (target under 10,000 ms).`;
  },
  async scaleLock(): Promise<string> {
    const r = await post("/weighbridge/demo/scale-lock", { facilityCode: "LAGOS" });
    const base = `${r.passType} ${kg(r.weightKg)} locked, HMAC-signed, no manual entry.`;
    return r.netWeightKg != null ? `${base} Net ${kg(r.netWeightKg)}, variance ${r.variancePercent?.toFixed(2)}%${r.isFlagged ? " (FLAGGED)" : ""}.` : `${base} Press again for the second pass.`;
  },
  async stopWork(): Promise<string> {
    const r = await put("/sitrep", {
      departmentName: "Conveyor System",
      status: "STOP_WORK",
      reasonCode: "CONVEYOR_BREAKDOWN",
      estimatedResumeAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
      updatedBy: "demo-supervisor",
      facilityCode: "LAGOS",
      affectedProducts: ["OIL"],
    });
    return `STOP WORK broadcast in ${r.propagationMs} ms; ${r.gateSignalsChanged} gate signal(s) changed. OIL trucks are held RED.`;
  },
  async resumeWork(): Promise<string> {
    const r = await put("/sitrep", { departmentName: "Conveyor System", status: "OPERATIONAL", updatedBy: "demo-supervisor" });
    return `Work resumed in ${r.propagationMs} ms; ${r.gateSignalsChanged} gate signal(s) changed.`;
  },
  async guardSweep(): Promise<string> {
    const r = await post("/security/sweep");
    return r.raised > 0 ? `${r.raised} guard(s) flagged POST_UNATTENDED (no check-in for 10+ minutes).` : "No new unattended posts right now.";
  },
  async scanRepeatFace(): Promise<string> {
    const approved: any[] = await get("/vms/bookings?status=APPROVED");
    const target = DEMO_CONTRACTORS.find((c) => approved.some((b) => b.bookingRef === c.ref));
    if (!target) throw new Error("All seeded contractors are already inside. Run `npm run seed` to reset the demo data.");
    const r = await post("/vms/gate/verify", { bookingRef: target.ref, nin: target.nin, liveImageBase64: `demo:${target.key}`, zoneCode: "LAGOS-GATE" });
    return r.cleared
      ? `${target.name} cleared in ${r.latencyMs} ms via ${r.via} (no NIMC call). Pass valid until ${hhmm(r.passExpiresAt)}.`
      : `${target.name} denied: ${r.reason}.`;
  },
};
