import { prisma, broadcast } from "../config/infra";
import { hashNin, randomToken, bookingRef } from "../utils/crypto";
import { verifyVisitorIdentity, identifyByFace } from "./biometricService";
import { ScanDirection, ScanResult, VisitStatus } from "@prisma/client";

const EARLY_ARRIVAL_MIN = 60; // may arrive up to 60 min before slot
const LATE_ARRIVAL_HOURS = 8; // slot stays usable for 8 h
const PASS_VALIDITY_HOURS = 8;

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface BookingInput {
  fullName: string;
  phone: string;
  email?: string;
  company?: string;
  nin: string;
  hostStaffId: string;
  hostName: string;
  facilityCode: string;
  allowedZones: string[]; // zone codes
  purpose: string;
  slotTime: Date;
  isWalkIn: boolean;
}

export async function createBooking(input: BookingInput) {
  const facility = await prisma.facility.findUnique({ where: { code: input.facilityCode } });
  if (!facility) throw new HttpError(404, `Unknown facility ${input.facilityCode}`);

  const ninHash = hashNin(input.nin);
  const visitor = await prisma.visitorIdentity.upsert({
    where: { ninHash },
    update: { phone: input.phone, email: input.email, company: input.company },
    create: {
      fullName: input.fullName,
      phone: input.phone,
      email: input.email,
      company: input.company,
      ninHash,
    },
  });

  const slot = await prisma.visitSlot.create({
    data: {
      bookingRef: bookingRef(),
      visitorId: visitor.id,
      facilityId: facility.id,
      hostStaffId: input.hostStaffId,
      hostName: input.hostName,
      purpose: input.purpose,
      allowedZones: input.allowedZones,
      slotTime: input.slotTime,
      isWalkIn: input.isWalkIn,
      approvalToken: randomToken(),
      status: VisitStatus.PENDING_APPROVAL,
    },
  });

  broadcast("vms:approval-requested", { bookingRef: slot.bookingRef, visitor: visitor.fullName, host: slot.hostName, walkIn: slot.isWalkIn }, ["gate", "security"]);
  return { slot, visitor: { id: visitor.id, fullName: visitor.fullName, nimcVerified: visitor.nimcVerified } };
}

export async function decideApproval(token: string, approve: boolean) {
  const slot = await prisma.visitSlot.findUnique({ where: { approvalToken: token } });
  if (!slot) throw new HttpError(404, "Invalid approval link");
  if (slot.status !== VisitStatus.PENDING_APPROVAL) throw new HttpError(409, `Already ${slot.status}`);

  const updated = await prisma.visitSlot.update({
    where: { id: slot.id },
    data: approve ? { status: VisitStatus.APPROVED, approvedAt: new Date() } : { status: VisitStatus.REJECTED },
  });
  broadcast("vms:approval-decided", { bookingRef: updated.bookingRef, status: updated.status }, ["gate", "security"]);
  return updated;
}

/** Gate kiosk: booking must be APPROVED and within the arrival window, then biometric verification. */
export async function gateVerify(input: { bookingRef: string; nin: string; liveImageBase64: string; zoneCode: string }) {
  const slot = await prisma.visitSlot.findUnique({
    where: { bookingRef: input.bookingRef },
    include: { visitor: true },
  });
  if (!slot) throw new HttpError(404, "Booking not found");

  const gateZone = await prisma.zone.findUnique({ where: { code: input.zoneCode } });
  if (!gateZone) throw new HttpError(404, `Unknown zone ${input.zoneCode}`);

  const log = (result: ScanResult, similarity?: number, latencyMs?: number) =>
    prisma.checkpointScan.create({
      data: {
        visitorId: slot.visitorId,
        slotId: slot.id,
        zoneId: gateZone.id,
        direction: ScanDirection.ENTRY,
        result,
        similarity,
        latencyMs,
      },
    });

  if (slot.status !== VisitStatus.APPROVED) {
    await log(ScanResult.DENIED_NOT_APPROVED);
    return { cleared: false, reason: `BOOKING_${slot.status}` };
  }

  const now = Date.now();
  const earliest = slot.slotTime.getTime() - EARLY_ARRIVAL_MIN * 60_000;
  const latest = slot.slotTime.getTime() + LATE_ARRIVAL_HOURS * 3_600_000;
  if (now < earliest || now > latest) {
    if (now > latest) await prisma.visitSlot.update({ where: { id: slot.id }, data: { status: VisitStatus.EXPIRED } });
    await log(ScanResult.DENIED_EXPIRED);
    return { cleared: false, reason: now > latest ? "SLOT_EXPIRED" : "TOO_EARLY" };
  }

  // The NIN typed/scanned must belong to this booking's visitor
  if (hashNin(input.nin) !== slot.visitor.ninHash) {
    await log(ScanResult.DENIED_NO_MATCH);
    return { cleared: false, reason: "NIN_DOES_NOT_MATCH_BOOKING" };
  }

  const outcome = await verifyVisitorIdentity({ nin: input.nin, liveImageBase64: input.liveImageBase64 });
  if (outcome.status === "REJECTED") {
    await log(ScanResult.DENIED_NO_MATCH, outcome.similarity, outcome.latencyMs);
    broadcast("vms:gate-denied", { bookingRef: slot.bookingRef, reason: outcome.reason }, ["gate", "security"]);
    return { cleared: false, reason: outcome.reason, similarity: outcome.similarity, latencyMs: outcome.latencyMs };
  }

  const passExpiresAt = new Date(now + PASS_VALIDITY_HOURS * 3_600_000);
  await prisma.visitSlot.update({
    where: { id: slot.id },
    data: { status: VisitStatus.CHECKED_IN, passExpiresAt },
  });
  await log(ScanResult.GRANTED, outcome.similarity, outcome.latencyMs);
  broadcast("vms:checked-in", { bookingRef: slot.bookingRef, visitor: slot.visitor.fullName, via: outcome.status }, ["gate", "security", "executive"]);

  return {
    cleared: true,
    via: outcome.status, // MATCH_LOCAL (no NIMC call) or VERIFIED_NIMC (first time)
    similarity: outcome.similarity,
    latencyMs: outcome.latencyMs,
    passExpiresAt,
    allowedZones: slot.allowedZones,
  };
}

/** Internal checkpoint: identify by face (1:N), enforce zone permission and pass expiry. */
export async function checkpointScan(input: { zoneCode: string; direction: ScanDirection; liveImageBase64: string }) {
  const zone = await prisma.zone.findUnique({ where: { code: input.zoneCode } });
  if (!zone) throw new HttpError(404, `Unknown zone ${input.zoneCode}`);

  const started = Date.now();
  const match = await identifyByFace(input.liveImageBase64);
  const latencyMs = Date.now() - started;

  if (!match) {
    await prisma.checkpointScan.create({
      data: { zoneId: zone.id, direction: input.direction, result: ScanResult.DENIED_NO_MATCH, latencyMs },
    });
    broadcast("vms:checkpoint-denied", { zone: zone.code, reason: "UNKNOWN_FACE" }, ["security"]);
    return { granted: false, reason: "UNKNOWN_FACE", latencyMs };
  }

  const slot = await prisma.visitSlot.findFirst({
    where: { visitorId: match.visitorId, status: VisitStatus.CHECKED_IN },
    orderBy: { slotTime: "desc" },
  });

  const record = (result: ScanResult) =>
    prisma.checkpointScan.create({
      data: {
        visitorId: match.visitorId,
        slotId: slot?.id,
        zoneId: zone.id,
        direction: input.direction,
        result,
        similarity: match.similarity,
        latencyMs,
      },
    });

  if (!slot) {
    await record(ScanResult.DENIED_NOT_APPROVED);
    return { granted: false, reason: "NO_ACTIVE_VISIT", latencyMs };
  }
  if (slot.passExpiresAt && slot.passExpiresAt.getTime() < Date.now()) {
    await record(ScanResult.DENIED_EXPIRED);
    broadcast("vms:overstay", { bookingRef: slot.bookingRef, zone: zone.code }, ["security", "gate"]);
    return { granted: false, reason: "PASS_EXPIRED", latencyMs };
  }
  if (input.direction === ScanDirection.ENTRY && zone.restricted && !slot.allowedZones.includes(zone.code)) {
    await record(ScanResult.DENIED_ZONE);
    broadcast("vms:zone-violation", { bookingRef: slot.bookingRef, zone: zone.code }, ["security"]);
    return { granted: false, reason: "ZONE_NOT_PERMITTED", latencyMs };
  }

  await record(ScanResult.GRANTED);
  if (input.direction === ScanDirection.EXIT && zone.type === "GATE") {
    await prisma.visitSlot.update({ where: { id: slot.id }, data: { status: VisitStatus.CHECKED_OUT } });
  }
  return { granted: true, similarity: match.similarity, latencyMs };
}

export async function listOverstays() {
  return prisma.visitSlot.findMany({
    where: { status: VisitStatus.CHECKED_IN, passExpiresAt: { lt: new Date() } },
    include: { visitor: { select: { fullName: true, phone: true } } },
  });
}

/** Periodic sweep (called from server.ts every minute): broadcast overstays. */
export async function overstaySweep(): Promise<void> {
  const overstays = await listOverstays();
  if (overstays.length > 0) {
    broadcast(
      "vms:overstay-list",
      overstays.map((s) => ({ bookingRef: s.bookingRef, visitor: s.visitor.fullName, expiredAt: s.passExpiresAt })),
      ["security", "gate"]
    );
  }
}
