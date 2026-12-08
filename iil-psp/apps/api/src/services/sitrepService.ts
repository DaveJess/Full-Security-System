import { DeptStatus, ProductType, StopReason } from "@prisma/client";
import { prisma, broadcast } from "../config/infra";
import { HttpError } from "./vmsService";
import { recomputeQueue } from "./atcQueueService";

export interface SitrepInput {
  departmentName: string;
  status: DeptStatus;
  reasonCode?: StopReason;
  estimatedResumeAt?: Date;
  updatedBy: string;
  facilityCode?: string; // omit = applies to all facilities
  affectedProducts?: ProductType[]; // omit/empty = all product lines
}

export async function getSitrepSummary() {
  const all = await prisma.departmentSitrep.findMany({ orderBy: { departmentName: "asc" } });
  const stopped = all.filter((d) => d.status === DeptStatus.STOP_WORK);
  return {
    productionStatus: stopped.length > 0 ? "STOP_WORK" : "OPERATIONAL",
    stoppedCount: stopped.length,
    departments: all,
  };
}

/** One-tap Stop Work / Resume Work. Broadcasts first (BO-06: < 5 s), then re-evaluates gate clearances. */
export async function setSitrep(input: SitrepInput) {
  const started = Date.now();
  const stopping = input.status === DeptStatus.STOP_WORK;
  if (stopping && (!input.reasonCode || !input.estimatedResumeAt)) {
    throw new HttpError(400, "STOP_WORK requires reasonCode and estimatedResumeAt");
  }

  let facilityId: string | null = null;
  if (input.facilityCode) {
    const f = await prisma.facility.findUnique({ where: { code: input.facilityCode } });
    if (!f) throw new HttpError(404, `Unknown facility ${input.facilityCode}`);
    facilityId = f.id;
  }

  const data = {
    status: input.status,
    reasonCode: stopping ? (input.reasonCode as StopReason) : null,
    estimatedResumeAt: stopping ? (input.estimatedResumeAt as Date) : null,
    updatedBy: input.updatedBy,
    ...(input.facilityCode !== undefined ? { facilityId } : {}),
    ...(input.affectedProducts !== undefined ? { affectedProducts: input.affectedProducts } : {}),
  };
  const row = await prisma.departmentSitrep.upsert({
    where: { departmentName: input.departmentName },
    update: data,
    create: { departmentName: input.departmentName, ...data, facilityId, affectedProducts: input.affectedProducts ?? [] },
  });

  const summary = await getSitrepSummary();
  broadcast("sitrep:updated", { sitrep: row, summary }); // to everyone: banner + gate + queue
  const changes = await recomputeQueue();
  return { sitrep: row, summary, gateSignalsChanged: changes.length, propagationMs: Date.now() - started };
}
