import {
  DeptStatus,
  ProductType,
  SignalState,
  SupplierTier,
  TruckStatus,
  FlowDirection,
  type AlgorithmConfig,
  type DepartmentSitrep,
  type TruckQueueSlot,
} from "@prisma/client";
import { prisma, broadcast } from "../config/infra";
import { HttpError } from "./vmsService";

const AMBER_BUFFER_SLOTS = 2; // trucks allowed in the gate buffer lane per facility+product
const DEFAULT_BAY_CAPACITY = 3;
const NEUTRAL_TIER_WEIGHT = 50; // used when seasonal storage mode is OFF

// ───────────── Config (MD rule builder) ─────────────

export async function getActiveConfig(): Promise<AlgorithmConfig> {
  const found = await prisma.algorithmConfig.findFirst({ where: { isActive: true } });
  if (found) return found;
  return prisma.algorithmConfig.create({ data: { name: "Default", isActive: true, updatedBy: "system" } });
}

export interface ConfigUpdate {
  storageModeActive?: boolean;
  depotWeight?: number;
  contractSupplierWeight?: number;
  spotSupplierWeight?: number;
  slotGraceMinutes?: number;
  autoReorderEnabled?: boolean;
  waitTimeWeightPerMin?: number;
  stagingReadyBonus?: number;
  updatedBy: string;
}

export async function updateConfig(update: ConfigUpdate): Promise<AlgorithmConfig> {
  const current = await getActiveConfig();
  const saved = await prisma.algorithmConfig.update({ where: { id: current.id }, data: update });
  broadcast("atc:config-updated", saved, ["atc", "executive"]);
  await recomputeQueue();
  return saved;
}

export async function setBayCapacity(facilityCode: string, productType: ProductType, maxConcurrent: number) {
  const facility = await prisma.facility.findUnique({ where: { code: facilityCode } });
  if (!facility) throw new HttpError(404, `Unknown facility ${facilityCode}`);
  const row = await prisma.bayCapacity.upsert({
    where: { facilityId_productType: { facilityId: facility.id, productType } },
    update: { maxConcurrent },
    create: { facilityId: facility.id, productType, maxConcurrent },
  });
  await recomputeQueue();
  return row;
}

// ───────────── Scoring ─────────────

export function tierWeight(tier: SupplierTier, cfg: AlgorithmConfig): number {
  if (!cfg.storageModeActive) return NEUTRAL_TIER_WEIGHT;
  switch (tier) {
    case SupplierTier.INTERNAL_DEPOT:
      return cfg.depotWeight;
    case SupplierTier.CONTRACT_SUPPLIER:
      return cfg.contractSupplierWeight;
    case SupplierTier.SPOT_SUPPLIER:
      return cfg.spotSupplierWeight;
  }
}

type ScoreInput = Pick<
  TruckQueueSlot,
  "supplierTier" | "scheduledSlotTime" | "checkInAtStagingTime" | "isDelayedReordered"
>;

/**
 * priority = tier weight (seasonal)
 *          + minutes waiting at staging * waitTimeWeightPerMin
 *          + stagingReadyBonus           (physically present at the yard)
 *          + up to +10 for how overdue the slot is
 *          + 2 * stagingReadyBonus       (fair re-insertion: delayed truck that has now arrived)
 */
export function computePriority(t: ScoreInput, cfg: AlgorithmConfig, now: Date): number {
  let score = tierWeight(t.supplierTier, cfg);
  const present = t.checkInAtStagingTime !== null;
  if (present) {
    const waitMin = Math.max(0, (now.getTime() - (t.checkInAtStagingTime as Date).getTime()) / 60_000);
    score += waitMin * cfg.waitTimeWeightPerMin + cfg.stagingReadyBonus;
  }
  const overdueMin = (now.getTime() - t.scheduledSlotTime.getTime()) / 60_000;
  score += Math.min(10, Math.max(0, overdueMin * 0.1));
  if (present && t.isDelayedReordered) score += cfg.stagingReadyBonus * 2;
  return Math.round(score * 100) / 100;
}

function isDelayed(t: TruckQueueSlot, cfg: AlgorithmConfig, now: Date): boolean {
  if (t.status !== TruckStatus.SCHEDULED || t.checkInAtStagingTime) return false;
  const deadline = t.scheduledSlotTime.getTime() + cfg.slotGraceMinutes * 60_000;
  const lateBySlot = now.getTime() > deadline;
  const lateByEta = t.etaMinutes !== null && now.getTime() + t.etaMinutes * 60_000 > deadline;
  return lateBySlot || lateByEta;
}

function isHalted(t: { facilityId: string; productType: ProductType }, sitreps: DepartmentSitrep[]): boolean {
  return sitreps.some(
    (s) =>
      s.status === DeptStatus.STOP_WORK &&
      (s.facilityId === null || s.facilityId === t.facilityId) &&
      (s.affectedProducts.length === 0 || s.affectedProducts.includes(t.productType))
  );
}

// ───────────── Engine ─────────────

interface Change {
  id: string;
  plate: string;
  facility: string;
  from: SignalState;
  to: SignalState;
  status: TruckStatus;
  delayed: boolean;
}

/** Re-evaluates delay flags, priorities and RED/AMBER/GREEN signals. Runs every 30 s and on every event. */
export async function recomputeQueue(): Promise<Change[]> {
  const now = new Date();
  const cfg = await getActiveConfig();
  const sitreps = await prisma.departmentSitrep.findMany({ where: { status: DeptStatus.STOP_WORK } });
  const bays = await prisma.bayCapacity.findMany();
  const capacity = new Map(bays.map((b) => [`${b.facilityId}|${b.productType}`, b.maxConcurrent]));

  const trucks = await prisma.truckQueueSlot.findMany({
    where: { status: { notIn: [TruckStatus.COMPLETED, TruckStatus.DIVERTED] } },
    include: { facility: { select: { code: true } } },
  });

  type Next = { status: TruckStatus; signalState: SignalState; priorityScore: number; isDelayedReordered: boolean };
  const next = new Map<string, Next>();

  // 1) delay detection + scores + stop-work revert
  for (const t of trucks) {
    let status = t.status;
    let delayedFlag = t.isDelayedReordered;
    if (cfg.autoReorderEnabled && isDelayed(t, cfg, now)) {
      status = TruckStatus.DELAYED_EN_ROUTE;
      delayedFlag = true;
    }
    if (status === TruckStatus.CLEARED && isHalted(t, sitreps)) status = TruckStatus.AT_STAGING; // re-hold
    const score = computePriority({ ...t, isDelayedReordered: delayedFlag }, cfg, now);
    next.set(t.id, {
      status,
      signalState: status === TruckStatus.CLEARED || status === TruckStatus.ON_WEIGHBRIDGE ? SignalState.GREEN : SignalState.RED,
      priorityScore: score,
      isDelayedReordered: delayedFlag,
    });
  }

  // 2) group by facility + product, assign signals
  const groups = new Map<string, TruckQueueSlot[]>();
  for (const t of trucks) {
    const key = `${t.facilityId}|${t.productType}`;
    const g = groups.get(key);
    if (g) g.push(t);
    else groups.set(key, [t]);
  }

  for (const [key, group] of groups) {
    const cap = capacity.get(key) ?? DEFAULT_BAY_CAPACITY;
    const inside = group.filter((t) => {
      const s = next.get(t.id)?.status;
      return s === TruckStatus.CLEARED || s === TruckStatus.ON_WEIGHBRIDGE;
    }).length;

    // strict FIFO fallback when auto-reorder is OFF: an absent earlier slot blocks later ones
    const earliestAbsent = group
      .filter((t) => !t.checkInAtStagingTime && next.get(t.id)?.status !== TruckStatus.CLEARED)
      .map((t) => t.scheduledSlotTime.getTime())
      .sort((a, b) => a - b)[0];

    const eligible = group.filter((t) => next.get(t.id)?.status === TruckStatus.AT_STAGING);
    eligible.sort((a, b) =>
      cfg.autoReorderEnabled
        ? (next.get(b.id)?.priorityScore ?? 0) - (next.get(a.id)?.priorityScore ?? 0)
        : a.scheduledSlotTime.getTime() - b.scheduledSlotTime.getTime()
    );

    let greens = Math.max(0, cap - inside);
    let ambers = AMBER_BUFFER_SLOTS;

    for (const t of eligible) {
      const n = next.get(t.id) as Next;
      const halted = isHalted(t, sitreps);
      const blocked = !cfg.autoReorderEnabled && earliestAbsent !== undefined && t.scheduledSlotTime.getTime() > earliestAbsent;
      if (halted || blocked) {
        n.signalState = SignalState.RED;
      } else if (greens > 0) {
        greens--;
        n.signalState = SignalState.GREEN;
        n.status = TruckStatus.CLEARED;
        n.isDelayedReordered = false; // re-insertion complete
      } else if (ambers > 0) {
        ambers--;
        n.signalState = SignalState.AMBER;
      } else {
        n.signalState = SignalState.RED;
      }
    }
  }

  // 3) persist changes
  const changes: Change[] = [];
  for (const t of trucks) {
    const n = next.get(t.id) as Next;
    const changed =
      n.status !== t.status ||
      n.signalState !== t.signalState ||
      n.isDelayedReordered !== t.isDelayedReordered ||
      Math.abs(n.priorityScore - t.priorityScore) > 0.01;
    if (!changed) continue;
    await prisma.truckQueueSlot.update({ where: { id: t.id }, data: n });
    if (n.signalState !== t.signalState || n.status !== t.status) {
      changes.push({
        id: t.id,
        plate: t.plateNumber,
        facility: t.facility.code,
        from: t.signalState,
        to: n.signalState,
        status: n.status,
        delayed: n.isDelayedReordered,
      });
    }
  }
  if (changes.length > 0) broadcast("atc:queue-updated", { changes }, ["atc", "gate", "executive"]);
  return changes;
}

export function startAtcScheduler(): void {
  setInterval(() => recomputeQueue().catch((e) => console.error("ATC recompute failed", e)), 30_000);
}

// ───────────── Operations ─────────────

export interface ConsignmentInput {
  reference: string;
  supplierName: string;
  supplierTier: SupplierTier;
  productType: ProductType;
  direction: FlowDirection;
  declaredKg: number;
  facilityCode: string;
  trucks: { plateNumber: string; driverName: string; driverPhone: string; scheduledSlotTime: Date }[];
}

export async function registerConsignment(input: ConsignmentInput) {
  const facility = await prisma.facility.findUnique({ where: { code: input.facilityCode } });
  if (!facility) throw new HttpError(404, `Unknown facility ${input.facilityCode}`);
  const perTruckKg = input.declaredKg / input.trucks.length;
  const consignment = await prisma.consignment.create({
    data: {
      reference: input.reference,
      supplierName: input.supplierName,
      supplierTier: input.supplierTier,
      productType: input.productType,
      direction: input.direction,
      totalTrucks: input.trucks.length,
      declaredKg: input.declaredKg,
      trucks: {
        create: input.trucks.map((t) => ({
          ...t,
          supplierTier: input.supplierTier,
          productType: input.productType,
          direction: input.direction,
          facilityId: facility.id,
          waybillDeclaredKg: perTruckKg,
        })),
      },
    },
    include: { trucks: true },
  });
  await recomputeQueue();
  return consignment;
}

export async function checkInAtStaging(truckId: string, gps?: { lat: number; lng: number }) {
  const truck = await prisma.truckQueueSlot.findUnique({ where: { id: truckId } });
  if (!truck) throw new HttpError(404, "Truck not found");
  if (truck.status === TruckStatus.COMPLETED || truck.status === TruckStatus.DIVERTED) {
    throw new HttpError(409, `Truck is ${truck.status}`);
  }
  await prisma.truckQueueSlot.update({
    where: { id: truckId },
    data: {
      checkInAtStagingTime: new Date(),
      status: TruckStatus.AT_STAGING,
      etaMinutes: 0,
      gpsLat: gps?.lat,
      gpsLng: gps?.lng,
    },
  });
  await recomputeQueue();
  return prisma.truckQueueSlot.findUniqueOrThrow({ where: { id: truckId } });
}

export async function updateGps(truckId: string, lat: number, lng: number, etaMinutes: number) {
  const truck = await prisma.truckQueueSlot.findUnique({ where: { id: truckId } });
  if (!truck) throw new HttpError(404, "Truck not found");
  await prisma.truckQueueSlot.update({ where: { id: truckId }, data: { gpsLat: lat, gpsLng: lng, etaMinutes } });
  await recomputeQueue();
  return prisma.truckQueueSlot.findUniqueOrThrow({ where: { id: truckId } });
}

export async function completeTruck(truckId: string) {
  const truck = await prisma.truckQueueSlot.findUnique({ where: { id: truckId } });
  if (!truck) throw new HttpError(404, "Truck not found");
  await prisma.truckQueueSlot.update({ where: { id: truckId }, data: { status: TruckStatus.COMPLETED } });
  await recomputeQueue();
}

export async function divertConsignment(
  consignmentId: string,
  splits: { facilityCode: string; truckCount: number }[]
) {
  const trucks = await prisma.truckQueueSlot.findMany({
    where: {
      consignmentId,
      status: { in: [TruckStatus.SCHEDULED, TruckStatus.DELAYED_EN_ROUTE, TruckStatus.AT_STAGING] },
    },
    orderBy: { scheduledSlotTime: "asc" },
    include: { facility: true },
  });
  const requested = splits.reduce((s, x) => s + x.truckCount, 0);
  if (trucks.length === 0) throw new HttpError(409, "No divertible trucks (all cleared, weighing or completed)");
  if (requested !== trucks.length) {
    throw new HttpError(400, `Split covers ${requested} trucks but ${trucks.length} are divertible`);
  }

  const targets = await prisma.facility.findMany({ where: { code: { in: splits.map((s) => s.facilityCode) } } });
  const byCode = new Map(targets.map((f) => [f.code, f]));
  for (const s of splits) if (!byCode.has(s.facilityCode)) throw new HttpError(404, `Unknown facility ${s.facilityCode}`);

  const notices: { plate: string; phone: string; message: string }[] = [];
  let i = 0;
  for (const s of splits) {
    const dest = byCode.get(s.facilityCode)!;
    for (let k = 0; k < s.truckCount; k++, i++) {
      const t = trucks[i]!;
      if (t.facilityId !== dest.id) {
        await prisma.truckQueueSlot.update({
          where: { id: t.id },
          data: { facilityId: dest.id, divertedFromFacilityId: t.facilityId, signalState: SignalState.RED },
        });
      }
      notices.push({
        plate: t.plateNumber,
        phone: t.driverPhone,
        message: `Truck ${t.plateNumber}: proceed to ${dest.name}. Await your signal.`,
      });
    }
  }
  // SMS/app delivery is not wired to a provider yet; notices are logged and pushed to dashboards.
  notices.forEach((n) => console.log(`[driver-notice] ${n.phone}: ${n.message}`));
  broadcast("atc:diversion", { consignmentId, notices }, ["atc", "executive"]);
  await recomputeQueue();
  return { diverted: notices.length, notices };
}

export async function getQueue(facilityCode?: string) {
  const facility = facilityCode ? await prisma.facility.findUnique({ where: { code: facilityCode } }) : null;
  if (facilityCode && !facility) throw new HttpError(404, `Unknown facility ${facilityCode}`);
  const rows = await prisma.truckQueueSlot.findMany({
    where: {
      status: { notIn: [TruckStatus.COMPLETED, TruckStatus.DIVERTED] },
      ...(facility ? { facilityId: facility.id } : {}),
    },
    include: {
      facility: { select: { code: true, name: true } },
      consignment: { select: { reference: true, supplierName: true } },
    },
    orderBy: [{ priorityScore: "desc" }],
  });
  const rank: Record<SignalState, number> = { GREEN: 0, AMBER: 1, RED: 2 };
  return rows.sort((a, b) => rank[a.signalState] - rank[b.signalState] || b.priorityScore - a.priorityScore);
}

/** Demo helper: one delayed slot-holder (high-priority tier) + one ready truck already at staging. */
export async function createDelayedScenario(facilityCode: string, productType: ProductType) {
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const now = Date.now();
  const a = await registerConsignment({
    reference: `DEMO-A-${tag}`,
    supplierName: "Adewale Spot Traders",
    supplierTier: SupplierTier.SPOT_SUPPLIER,
    productType,
    direction: FlowDirection.INBOUND,
    declaredKg: 30000,
    facilityCode,
    trucks: [{ plateNumber: `LSR-${tag}-AA`, driverName: "Musa Ibrahim", driverPhone: "08030000001", scheduledSlotTime: new Date(now - 40 * 60_000) }],
  });
  const b = await registerConsignment({
    reference: `DEMO-B-${tag}`,
    supplierName: "Ibadan Depot 1 Transfer",
    supplierTier: SupplierTier.INTERNAL_DEPOT,
    productType,
    direction: FlowDirection.INBOUND,
    declaredKg: 28000,
    facilityCode,
    trucks: [{ plateNumber: `IBD-${tag}-BB`, driverName: "Chidi Okeke", driverPhone: "08030000002", scheduledSlotTime: new Date(now - 5 * 60_000) }],
  });
  const delayed = a.trucks[0]!;
  const ready = b.trucks[0]!;
  await checkInAtStaging(ready.id);
  return { delayedTruckId: delayed.id, readyTruckId: ready.id };
}
