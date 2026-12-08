import crypto from "crypto";
import { Prisma, VerifiedStatus } from "@prisma/client";
import { prisma, broadcast } from "../config/infra";
import { env } from "../config/env";
import { HttpError } from "./vmsService";

const UNATTENDED_AFTER_MIN = 10;

/** Guard biometric templates are hashed with a distinct prefix and live only in the `security` schema. */
export function hashTemplate(token: string): string {
  return crypto.createHmac("sha256", env.NIN_HASH_PEPPER).update(`guard-template:${token}`).digest("hex");
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function toDay(dateStr?: string): Date {
  const d = dateStr ? new Date(dateStr) : new Date();
  if (Number.isNaN(d.getTime())) throw new HttpError(400, "Invalid date");
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

interface CheckInEntry {
  at: string;
  postCode: string;
  method: "NFC" | "GEO";
  lat?: number;
  lng?: number;
}

function entriesOf(json: Prisma.JsonValue): CheckInEntry[] {
  return Array.isArray(json) ? (json as unknown as CheckInEntry[]) : [];
}

// ───────────── Registry ─────────────

export async function createPost(input: { code: string; name: string; facilityCode: string; lat: number; lng: number; radiusM?: number; nfcTagId?: string }) {
  return prisma.dutyPost.create({ data: { ...input, radiusM: input.radiusM ?? 50 } });
}

export async function registerGuard(input: {
  guardCode: string;
  fullName: string;
  vendorName: string;
  biometricToken: string;
  assignedPostCode?: string;
}) {
  const post = input.assignedPostCode ? await prisma.dutyPost.findUnique({ where: { code: input.assignedPostCode } }) : null;
  if (input.assignedPostCode && !post) throw new HttpError(404, `Unknown post ${input.assignedPostCode}`);
  const guard = await prisma.securityGuard.create({
    data: {
      guardCode: input.guardCode,
      fullName: input.fullName,
      vendorName: input.vendorName,
      biometricTemplateHash: hashTemplate(input.biometricToken),
      assignedPostId: post?.id,
    },
  });
  const { biometricTemplateHash: _h, ...safe } = guard;
  return safe;
}

async function authGuard(guardCode: string, biometricToken: string) {
  const guard = await prisma.securityGuard.findUnique({ where: { guardCode } });
  if (!guard || !guard.active) throw new HttpError(404, "Guard not found or inactive");
  if (!sameHash(guard.biometricTemplateHash, hashTemplate(biometricToken))) throw new HttpError(401, "BIOMETRIC_MISMATCH");
  return guard;
}

// ───────────── Shift + duty-post verification ─────────────

export async function clockIn(guardCode: string, biometricToken: string) {
  const guard = await authGuard(guardCode, biometricToken);
  const open = await prisma.guardShiftLog.findFirst({ where: { guardId: guard.id, clockOut: null } });
  if (open) throw new HttpError(409, "Shift already open");
  const now = new Date();
  const shift = await prisma.guardShiftLog.create({
    data: { guardId: guard.id, clockIn: now, shiftDate: toDay(), verifiedStatus: VerifiedStatus.VERIFIED },
  });
  broadcast("security:clock-in", { guardCode, vendor: guard.vendorName }, ["security"]);
  return shift;
}

export async function clockOut(guardCode: string, biometricToken: string) {
  const guard = await authGuard(guardCode, biometricToken);
  const open = await prisma.guardShiftLog.findFirst({ where: { guardId: guard.id, clockOut: null }, orderBy: { clockIn: "desc" } });
  if (!open) throw new HttpError(409, "No open shift");
  return prisma.guardShiftLog.update({ where: { id: open.id }, data: { clockOut: new Date() } });
}

export async function postCheckIn(input: {
  guardCode: string;
  biometricToken: string;
  postCode: string;
  method: "NFC" | "GEO";
  nfcTagId?: string;
  lat?: number;
  lng?: number;
}) {
  const guard = await authGuard(input.guardCode, input.biometricToken);
  const post = await prisma.dutyPost.findUnique({ where: { code: input.postCode } });
  if (!post) throw new HttpError(404, `Unknown post ${input.postCode}`);
  const shift = await prisma.guardShiftLog.findFirst({ where: { guardId: guard.id, clockOut: null }, orderBy: { clockIn: "desc" } });
  if (!shift) throw new HttpError(409, "NO_OPEN_SHIFT");
  if (guard.assignedPostId && guard.assignedPostId !== post.id) throw new HttpError(409, "WRONG_POST");

  if (input.method === "NFC") {
    if (!post.nfcTagId || input.nfcTagId !== post.nfcTagId) throw new HttpError(403, "NFC_TAG_MISMATCH");
  } else {
    if (input.lat === undefined || input.lng === undefined) throw new HttpError(400, "lat/lng required for GEO");
    const dist = haversineM(input.lat, input.lng, post.lat, post.lng);
    if (dist > post.radiusM) throw new HttpError(403, `OUTSIDE_GEOFENCE (${Math.round(dist)} m from post)`);
  }

  const entry: CheckInEntry = { at: new Date().toISOString(), postCode: post.code, method: input.method, lat: input.lat, lng: input.lng };
  await prisma.guardShiftLog.update({
    where: { id: shift.id },
    data: { postCheckIns: [...entriesOf(shift.postCheckIns), entry] as unknown as Prisma.InputJsonValue, verifiedStatus: VerifiedStatus.VERIFIED },
  });
  broadcast("security:post-checkin", { guardCode: guard.guardCode, post: post.code }, ["security"]);
  return { ok: true, post: post.code, at: entry.at };
}

/** FR-2.2: no check-in for 10 minutes -> POST_UNATTENDED (broadcast once per lapse). Runs every minute. */
export async function sweepUnattended(): Promise<number> {
  const open = await prisma.guardShiftLog.findMany({
    where: { clockOut: null },
    include: { guard: { include: { assignedPost: true } } },
  });
  const now = Date.now();
  let raised = 0;
  for (const s of open) {
    const entries = entriesOf(s.postCheckIns);
    const lastAt = entries.length > 0 ? new Date(entries[entries.length - 1]!.at).getTime() : s.clockIn.getTime();
    const minutes = Math.floor((now - lastAt) / 60_000);
    if (minutes >= UNATTENDED_AFTER_MIN && s.verifiedStatus !== VerifiedStatus.MISSED_CHECKIN) {
      await prisma.guardShiftLog.update({ where: { id: s.id }, data: { verifiedStatus: VerifiedStatus.MISSED_CHECKIN } });
      broadcast(
        "security:post-unattended",
        { guardCode: s.guard.guardCode, guard: s.guard.fullName, post: s.guard.assignedPost?.code ?? null, minutes },
        ["security", "executive"]
      );
      raised++;
    }
  }
  return raised;
}

export function startGuardScheduler(): void {
  setInterval(() => sweepUnattended().catch((e) => console.error("guard sweep failed", e)), 60_000);
}

// ───────────── Vendor invoice reconciliation (FR-2.3) ─────────────

export async function setBilling(vendorName: string, billedCount: number, ratePerGuardNgn: number, dateStr?: string) {
  const shiftDate = toDay(dateStr);
  return prisma.vendorInvoiceAudit.upsert({
    where: { vendorName_shiftDate: { vendorName, shiftDate } },
    update: { billedCount, ratePerGuardNgn },
    create: { vendorName, shiftDate, billedCount, verifiedCount: 0, ratePerGuardNgn },
  });
}

/** Verified = distinct guards with a biometric clock-in AND at least one verified duty-post check-in that day. */
export async function reconcile(dateStr?: string) {
  const shiftDate = toDay(dateStr);
  const shifts = await prisma.guardShiftLog.findMany({ where: { shiftDate }, include: { guard: true } });
  const verified = new Map<string, Set<string>>();
  const present = new Map<string, Set<string>>();
  for (const s of shifts) {
    const v = s.guard.vendorName;
    if (!present.has(v)) present.set(v, new Set());
    present.get(v)!.add(s.guardId);
    if (entriesOf(s.postCheckIns).length > 0) {
      if (!verified.has(v)) verified.set(v, new Set());
      verified.get(v)!.add(s.guardId);
    }
  }
  const audits = await prisma.vendorInvoiceAudit.findMany({ where: { shiftDate } });
  const vendors = new Set<string>([...audits.map((a) => a.vendorName), ...present.keys()]);

  const rows = [];
  for (const vendorName of vendors) {
    const audit = audits.find((a) => a.vendorName === vendorName);
    const billed = audit?.billedCount ?? 0;
    const rate = audit?.ratePerGuardNgn ?? 0;
    const verifiedCount = verified.get(vendorName)?.size ?? 0;
    const clockedIn = present.get(vendorName)?.size ?? 0;
    if (audit) {
      await prisma.vendorInvoiceAudit.update({ where: { id: audit.id }, data: { verifiedCount } });
    }
    const overbilled = Math.max(0, billed - verifiedCount);
    rows.push({
      vendorName,
      date: shiftDate.toISOString().slice(0, 10),
      billedCount: billed,
      clockedInCount: clockedIn,
      verifiedCount,
      overbilledGuards: overbilled,
      variancePercent: billed > 0 ? Math.round((overbilled / billed) * 1000) / 10 : 0,
      ratePerGuardNgn: rate,
      overbillingNgn: overbilled * rate,
    });
  }
  return rows;
}

export async function listGuards() {
  const guards = await prisma.securityGuard.findMany({
    include: { assignedPost: { select: { code: true, name: true } }, shifts: { orderBy: { clockIn: "desc" }, take: 1 } },
    orderBy: { guardCode: "asc" },
  });
  return guards.map(({ biometricTemplateHash: _h, shifts, ...g }) => ({
    ...g,
    currentShift: shifts[0] ? { clockIn: shifts[0].clockIn, clockOut: shifts[0].clockOut, status: shifts[0].verifiedStatus, checkIns: entriesOf(shifts[0].postCheckIns).length } : null,
  }));
}
