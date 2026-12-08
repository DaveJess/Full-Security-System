import crypto from "crypto";
import {
  FlowDirection,
  PassSequence,
  PassType,
  SignalState,
  TruckStatus,
  type WeighbridgeRecord,
} from "@prisma/client";
import { prisma, broadcast } from "../config/infra";
import { env } from "../config/env";
import { HttpError } from "./vmsService";
import { recomputeQueue } from "./atcQueueService";
import { signBody } from "../middleware/edgeAuth";

const VARIANCE_LIMIT_PERCENT = 0.5;
const MAX_PLAUSIBLE_KG = 120_000;

export interface ReadingInput {
  readingId: string;
  deviceId: string;
  facilityCode: string;
  weightKg: number;
  capturedAt: Date;
  plateNumber?: string;
  snapshotUrl?: string;
}

const normPlate = (p: string): string => p.replace(/[\s-]/g, "").toUpperCase();

function passTypeFor(direction: FlowDirection, seq: PassSequence): PassType {
  const inbound = direction === FlowDirection.INBOUND;
  if (seq === PassSequence.FIRST_PASS) return inbound ? PassType.GROSS : PassType.TARE;
  return inbound ? PassType.TARE : PassType.GROSS;
}

/** Computes net weight + waybill variance for a truck once both passes exist. */
async function settle(truckId: string): Promise<{ record: WeighbridgeRecord; flagReasons: string[] } | null> {
  const records = await prisma.weighbridgeRecord.findMany({
    where: { truckSlotId: truckId },
    orderBy: { capturedAt: "asc" },
  });
  const first = records.find((r) => r.passSequence === PassSequence.FIRST_PASS);
  const second = records.find((r) => r.passSequence === PassSequence.SECOND_PASS);
  if (!first || !second) return null;

  const truck = await prisma.truckQueueSlot.findUniqueOrThrow({ where: { id: truckId } });
  const net = Math.abs(first.weightKg - second.weightKg);
  const declared = truck.waybillDeclaredKg;
  const variance = declared && declared > 0 ? (Math.abs(net - declared) / declared) * 100 : null;

  const flagReasons: string[] = [];
  if (variance !== null && variance > VARIANCE_LIMIT_PERCENT) flagReasons.push("VARIANCE_ALERT");
  const grossFirst = first.passType === PassType.GROSS;
  if ((grossFirst && first.weightKg < second.weightKg) || (!grossFirst && first.weightKg > second.weightKg)) {
    flagReasons.push("GROSS_LIGHTER_THAN_TARE");
  }
  const overridden = await prisma.weightOverrideAudit.count({
    where: { weighbridgeRecordId: { in: [first.id, second.id] } },
  });
  if (overridden > 0) flagReasons.push("MANUAL_OVERRIDE");
  const flagged = flagReasons.length > 0;

  const data = { netWeightKg: net, variancePercent: variance, isFlagged: flagged, waybillDeclaredKg: declared };
  await prisma.weighbridgeRecord.update({ where: { id: first.id }, data });
  const updated = await prisma.weighbridgeRecord.update({ where: { id: second.id }, data });
  return { record: updated, flagReasons };
}

/**
 * Ingests one stabilised, HMAC-verified reading from an edge daemon.
 * The signature has already been verified by middleware; it is stored for audit and used for idempotency
 * (store-and-forward retries never create duplicate passes).
 */
export async function ingestReading(input: ReadingInput, signature: string) {
  if (!(input.weightKg > 0) || input.weightKg > MAX_PLAUSIBLE_KG) throw new HttpError(422, "IMPLAUSIBLE_WEIGHT");

  const existing = await prisma.weighbridgeRecord.findFirst({ where: { hmacSignature: signature } });
  if (existing) return { duplicate: true as const, record: existing, flagReasons: [] as string[] };

  const facility = await prisma.facility.findUnique({ where: { code: input.facilityCode } });
  if (!facility) throw new HttpError(404, `Unknown facility ${input.facilityCode}`);

  const candidates = await prisma.truckQueueSlot.findMany({
    where: {
      facilityId: facility.id,
      signalState: SignalState.GREEN,
      status: { in: [TruckStatus.CLEARED, TruckStatus.ON_WEIGHBRIDGE] },
    },
  });
  let truck = input.plateNumber
    ? candidates.find((t) => normPlate(t.plateNumber) === normPlate(input.plateNumber as string))
    : candidates.length === 1
      ? candidates[0]
      : undefined;
  if (!truck) {
    const reason =
      candidates.length === 0
        ? "NO_GREEN_TRUCK_AT_FACILITY"
        : input.plateNumber
          ? "PLATE_NOT_CLEARED"
          : "AMBIGUOUS_TRUCK_SEND_PLATE";
    throw new HttpError(409, reason);
  }

  const prior = await prisma.weighbridgeRecord.findMany({ where: { truckSlotId: truck.id }, orderBy: { capturedAt: "asc" } });
  if (prior.length >= 2) throw new HttpError(409, "TRUCK_ALREADY_WEIGHED_TWICE");
  const seq = prior.length === 0 ? PassSequence.FIRST_PASS : PassSequence.SECOND_PASS;
  const ticketNumber =
    prior[0]?.ticketNumber ??
    `WB-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

  let record: WeighbridgeRecord;
  try {
    record = await prisma.weighbridgeRecord.create({
      data: {
        ticketNumber,
        truckSlotId: truck.id,
        passSequence: seq,
        passType: passTypeFor(truck.direction, seq),
        weightKg: input.weightKg,
        waybillDeclaredKg: truck.waybillDeclaredKg,
        hmacSignature: signature,
        snapshotUrl: input.snapshotUrl,
        deviceId: input.deviceId,
        capturedAt: input.capturedAt,
      },
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") throw new HttpError(409, "PASS_ALREADY_RECORDED");
    throw e;
  }

  broadcast(
    "weighbridge:reading",
    { ticketNumber, plate: truck.plateNumber, passType: record.passType, weightKg: record.weightKg, facility: input.facilityCode },
    ["weighbridge", "executive", "atc"]
  );

  let flagReasons: string[] = [];
  if (seq === PassSequence.FIRST_PASS) {
    await prisma.truckQueueSlot.update({ where: { id: truck.id }, data: { status: TruckStatus.ON_WEIGHBRIDGE } });
  } else {
    const settled = await settle(truck.id);
    if (settled) {
      record = settled.record;
      flagReasons = settled.flagReasons;
    }
    await prisma.truckQueueSlot.update({ where: { id: truck.id }, data: { status: TruckStatus.COMPLETED } });
    broadcast(
      "weighbridge:settled",
      {
        ticketNumber,
        plate: truck.plateNumber,
        netWeightKg: record.netWeightKg,
        declaredKg: record.waybillDeclaredKg,
        variancePercent: record.variancePercent,
        flagged: record.isFlagged,
        flagReasons,
      },
      ["weighbridge", "executive"]
    );
    if (record.isFlagged) {
      broadcast("weighbridge:variance-alert", { ticketNumber, plate: truck.plateNumber, flagReasons, variancePercent: record.variancePercent }, [
        "executive",
        "weighbridge",
      ]);
    }
    await recomputeQueue();
  }
  return { duplicate: false as const, record, flagReasons };
}

// ───────────── Supervisor override (BRD Rule 5) ─────────────

/**
 * Placeholder supervisor signature until JWT/RBAC lands: HMAC(JWT_SECRET, recordId|newWeightKg|supervisorId).
 * Every override is written to an append-only audit table and broadcast to executives.
 */
export function overrideSignature(recordId: string, newWeightKg: number, supervisorId: string): string {
  return crypto.createHmac("sha256", env.JWT_SECRET).update(`${recordId}|${newWeightKg}|${supervisorId}`).digest("hex");
}

export async function overrideWeight(input: {
  recordId: string;
  newWeightKg: number;
  reason: string;
  supervisorId: string;
  supervisorSignature: string;
}) {
  const expected = overrideSignature(input.recordId, input.newWeightKg, input.supervisorId);
  const a = Buffer.from(input.supervisorSignature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, "INVALID_SUPERVISOR_SIGNATURE");

  const record = await prisma.weighbridgeRecord.findUnique({ where: { id: input.recordId } });
  if (!record) throw new HttpError(404, "Record not found");

  await prisma.weightOverrideAudit.create({
    data: {
      weighbridgeRecordId: record.id,
      originalWeightKg: record.weightKg,
      newWeightKg: input.newWeightKg,
      reason: input.reason,
      supervisorId: input.supervisorId,
      supervisorSignature: input.supervisorSignature,
    },
  });
  await prisma.weighbridgeRecord.update({ where: { id: record.id }, data: { weightKg: input.newWeightKg, isFlagged: true } });
  await settle(record.truckSlotId);
  broadcast(
    "weighbridge:override-alert",
    { ticketNumber: record.ticketNumber, from: record.weightKg, to: input.newWeightKg, supervisor: input.supervisorId, reason: input.reason },
    ["executive", "weighbridge"]
  );
  return prisma.weighbridgeRecord.findUniqueOrThrow({ where: { id: record.id } });
}

// ───────────── Demo: "Simulate Weighbridge Truck Scale Lock" ─────────────

/** Server-side stand-in for an edge daemon so the browser demo needs no hardware and no secret. */
export async function simulateScaleLock(input: { facilityCode: string; plateNumber?: string; weightKg?: number; tareKg?: number }) {
  const facility = await prisma.facility.findUnique({ where: { code: input.facilityCode } });
  if (!facility) throw new HttpError(404, `Unknown facility ${input.facilityCode}`);
  const candidates = await prisma.truckQueueSlot.findMany({
    where: { facilityId: facility.id, signalState: SignalState.GREEN, status: { in: [TruckStatus.CLEARED, TruckStatus.ON_WEIGHBRIDGE] } },
    orderBy: { priorityScore: "desc" },
  });
  const truck = input.plateNumber ? candidates.find((t) => normPlate(t.plateNumber) === normPlate(input.plateNumber as string)) : candidates[0];
  if (!truck) throw new HttpError(409, "NO_GREEN_TRUCK_AT_FACILITY");

  const done = await prisma.weighbridgeRecord.count({ where: { truckSlotId: truck.id } });
  const tare = input.tareKg ?? 15_000;
  const declared = truck.waybillDeclaredKg ?? 30_000;
  const isGrossPass = passTypeFor(truck.direction, done === 0 ? PassSequence.FIRST_PASS : PassSequence.SECOND_PASS) === PassType.GROSS;
  const weightKg = input.weightKg ?? (isGrossPass ? declared + tare : tare);

  const payload = {
    readingId: crypto.randomUUID(),
    deviceId: "DEMO-SIM",
    facilityCode: input.facilityCode,
    weightKg,
    capturedAt: new Date().toISOString(),
    plateNumber: truck.plateNumber,
    snapshotUrl: "snapshot://demo-simulated",
  };
  const signature = signBody(JSON.stringify(payload));
  return ingestReading({ ...payload, capturedAt: new Date(payload.capturedAt) }, signature);
}
