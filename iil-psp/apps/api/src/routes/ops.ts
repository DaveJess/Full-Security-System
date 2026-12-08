import { Router, type Request, type Response, type NextFunction, type RequestHandler } from "express";
import { z } from "zod";
import { DeptStatus, ProductType, StopReason } from "@prisma/client";
import { demoOnly, requireRole } from "../middleware/auth";
import { prisma } from "../config/infra";
import { verifyEdgeSignature } from "../middleware/edgeAuth";
import * as wb from "../services/weighbridgeService";
import { HttpError } from "../services/vmsService";
import * as sitrep from "../services/sitrepService";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next: NextFunction) => {
    fn(req, res).catch(next);
  };

// ───────────── /api/v1/weighbridge ─────────────

export const weighbridgeRouter = Router();

const readingSchema = z.object({
  readingId: z.string().min(8),
  deviceId: z.string().min(2),
  facilityCode: z.string().min(1),
  weightKg: z.number().positive(),
  capturedAt: z.coerce.date(),
  plateNumber: z.string().optional(),
  snapshotUrl: z.string().optional(),
});

// Edge daemons only: unsigned or tampered payloads never reach the handler (401).
weighbridgeRouter.post(
  "/readings",
  verifyEdgeSignature,
  wrap(async (req, res) => {
    const input = readingSchema.parse(req.body);
    const result = await wb.ingestReading(input, res.locals.edgeSignature as string);
    res.status(result.duplicate ? 200 : 201).json({
      duplicate: result.duplicate,
      ticketNumber: result.record.ticketNumber,
      passSequence: result.record.passSequence,
      passType: result.record.passType,
      weightKg: result.record.weightKg,
      netWeightKg: result.record.netWeightKg,
      variancePercent: result.record.variancePercent,
      isFlagged: result.record.isFlagged,
      flagReasons: result.flagReasons,
    });
  })
);

weighbridgeRouter.get(
  "/records",
  wrap(async (_req, res) => {
    const rows = await prisma.weighbridgeRecord.findMany({
      orderBy: { capturedAt: "desc" },
      take: 100,
      include: { truck: { select: { plateNumber: true, driverName: true, productType: true } } },
    });
    res.json(rows.map(({ hmacSignature: _s, ...r }) => r));
  })
);

weighbridgeRouter.post(
  "/override",
  requireRole("MD", "PRODUCTION_SUPERVISOR"),
  wrap(async (req, res) => {
    const b = z
      .object({
        recordId: z.string(),
        newWeightKg: z.number().positive(),
        reason: z.string().min(5),
        supervisorId: z.string().min(2).optional(),
        supervisorSignature: z.string().min(16).optional(),
      })
      .parse(req.body);
    // Signed-in supervisor: the server issues the signature for the authenticated identity.
    const supervisorId = req.user ? req.user.id : b.supervisorId;
    if (!supervisorId) throw new HttpError(400, "supervisorId required");
    const supervisorSignature = req.user ? wb.overrideSignature(b.recordId, b.newWeightKg, supervisorId) : b.supervisorSignature;
    if (!supervisorSignature) throw new HttpError(400, "supervisorSignature required");
    res.json(await wb.overrideWeight({ recordId: b.recordId, newWeightKg: b.newWeightKg, reason: b.reason, supervisorId, supervisorSignature }));
  })
);

weighbridgeRouter.get(
  "/overrides",
  wrap(async (_req, res) => {
    res.json(await prisma.weightOverrideAudit.findMany({ orderBy: { createdAt: "desc" }, take: 100 }));
  })
);

weighbridgeRouter.post(
  "/demo/scale-lock",
  demoOnly,
  wrap(async (req, res) => {
    const b = z
      .object({
        facilityCode: z.string().default("LAGOS"),
        plateNumber: z.string().optional(),
        weightKg: z.number().positive().optional(),
        tareKg: z.number().positive().optional(),
      })
      .parse(req.body ?? {});
    const r = await wb.simulateScaleLock(b);
    res.status(201).json({
      ticketNumber: r.record.ticketNumber,
      passType: r.record.passType,
      weightKg: r.record.weightKg,
      netWeightKg: r.record.netWeightKg,
      variancePercent: r.record.variancePercent,
      isFlagged: r.record.isFlagged,
      flagReasons: r.flagReasons,
    });
  })
);

// ───────────── /api/v1/sitrep ─────────────

export const sitrepRouter = Router();

sitrepRouter.get("/", wrap(async (_req, res) => void res.json(await sitrep.getSitrepSummary())));

sitrepRouter.put(
  "/",
  requireRole("MD", "PRODUCTION_SUPERVISOR"),
  wrap(async (req, res) => {
    const b = z
      .object({
        departmentName: z.string().min(2),
        status: z.nativeEnum(DeptStatus),
        reasonCode: z.nativeEnum(StopReason).optional(),
        estimatedResumeAt: z.coerce.date().optional(),
        updatedBy: z.string().min(2),
        facilityCode: z.string().optional(),
        affectedProducts: z.array(z.nativeEnum(ProductType)).optional(),
      })
      .parse(req.body);
    res.json(await sitrep.setSitrep(b));
  })
);
