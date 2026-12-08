import { Router, type Request, type Response, type NextFunction, type RequestHandler } from "express";
import { z } from "zod";
import { AlertStatus, SensorType } from "@prisma/client";
import { demoOnly, requireRole } from "../middleware/auth";
import { prisma, broadcast } from "../config/infra";
import { verifyEdgeSignature } from "../middleware/edgeAuth";
import { HttpError } from "../services/vmsService";
import * as guards from "../services/guardService";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next: NextFunction) => {
    fn(req, res).catch(next);
  };

// ───────────── Fence-tripping logic (FR-2.5) ─────────────

interface FenceInput {
  sectorCode: string;
  sensorType: SensorType;
  severity: number;
  lat?: number;
  lng?: number;
  detectedAt?: Date;
}

/** Simulated ONVIF PTZ dispatch: records which camera/preset was slewed. Real ONVIF SOAP calls plug in here. */
function dispatchPtz(sectorCode: string): { camera: string; preset: string; command: string } {
  const out = { camera: `CAM-${sectorCode}`, preset: `PRESET-${sectorCode}`, command: "ONVIF ContinuousMove/GotoPreset" };
  console.log(`[ptz] ${out.camera} -> ${out.preset}`);
  return out;
}

export async function ingestFenceEvent(input: FenceInput) {
  const started = input.detectedAt?.getTime() ?? Date.now();
  const zone = await prisma.zone.findUnique({ where: { code: input.sectorCode } });
  const ptz = dispatchPtz(input.sectorCode);
  const event = await prisma.perimeterFenceEvent.create({
    data: {
      sectorCode: input.sectorCode,
      zoneId: zone?.id,
      sensorType: input.sensorType,
      severity: input.severity,
      lat: input.lat,
      lng: input.lng,
      ptzCameraPreset: ptz.preset,
      status: AlertStatus.ACTIVE,
    },
  });
  const responseMs = Date.now() - started;
  broadcast("perimeter:breach", { event, ptz, responseMs, zoneName: zone?.name ?? input.sectorCode }); // everyone: map + banner + alarm
  return { event, ptz, responseMs };
}

// ───────────── /api/v1/security ─────────────

export const securityRouter = Router();
const token = z.string().min(3);

securityRouter.get("/posts", wrap(async (_req, res) => void res.json(await prisma.dutyPost.findMany({ orderBy: { code: "asc" } }))));

securityRouter.post(
  "/posts",
  requireRole("CSO", "MD"),
  wrap(async (req, res) => {
    const b = z
      .object({ code: z.string().min(2), name: z.string().min(2), facilityCode: z.string(), lat: z.number(), lng: z.number(), radiusM: z.number().int().positive().optional(), nfcTagId: z.string().optional() })
      .parse(req.body);
    res.status(201).json(await guards.createPost(b));
  })
);

securityRouter.get("/guards", wrap(async (_req, res) => void res.json(await guards.listGuards())));

securityRouter.post(
  "/guards",
  requireRole("CSO", "MD"),
  wrap(async (req, res) => {
    const b = z
      .object({ guardCode: z.string().min(2), fullName: z.string().min(2), vendorName: z.string().min(2), biometricToken: token, assignedPostCode: z.string().optional() })
      .parse(req.body);
    res.status(201).json(await guards.registerGuard(b));
  })
);

securityRouter.post(
  "/clock-in",
  wrap(async (req, res) => {
    const b = z.object({ guardCode: z.string(), biometricToken: token }).parse(req.body);
    res.status(201).json(await guards.clockIn(b.guardCode, b.biometricToken));
  })
);

securityRouter.post(
  "/clock-out",
  wrap(async (req, res) => {
    const b = z.object({ guardCode: z.string(), biometricToken: token }).parse(req.body);
    res.json(await guards.clockOut(b.guardCode, b.biometricToken));
  })
);

securityRouter.post(
  "/post-checkin",
  wrap(async (req, res) => {
    const b = z
      .object({
        guardCode: z.string(),
        biometricToken: token,
        postCode: z.string(),
        method: z.enum(["NFC", "GEO"]),
        nfcTagId: z.string().optional(),
        lat: z.number().optional(),
        lng: z.number().optional(),
      })
      .parse(req.body);
    res.json(await guards.postCheckIn(b));
  })
);

securityRouter.get("/reconciliation", wrap(async (req, res) => void res.json(await guards.reconcile(typeof req.query.date === "string" ? req.query.date : undefined))));

securityRouter.put(
  "/billing",
  requireRole("CSO", "MD"),
  wrap(async (req, res) => {
    const b = z
      .object({ vendorName: z.string(), billedCount: z.number().int().min(0), ratePerGuardNgn: z.number().int().min(0).default(0), date: z.string().optional() })
      .parse(req.body);
    res.json(await guards.setBilling(b.vendorName, b.billedCount, b.ratePerGuardNgn, b.date));
  })
);

securityRouter.post("/sweep", wrap(async (_req, res) => void res.json({ raised: await guards.sweepUnattended() })));

// ───────────── /api/v1/perimeter ─────────────

export const perimeterRouter = Router();

const fenceSchema = z.object({
  sectorCode: z.string().min(2),
  sensorType: z.nativeEnum(SensorType).default(SensorType.FENCE_TRIPPING),
  severity: z.number().int().min(1).max(5).default(3),
  lat: z.number().optional(),
  lng: z.number().optional(),
  detectedAt: z.coerce.date().optional(),
});

// Real sensors: HMAC-signed, same scheme as the weighbridge daemon.
perimeterRouter.post(
  "/fence-tripping",
  verifyEdgeSignature,
  wrap(async (req, res) => {
    res.status(201).json(await ingestFenceEvent(fenceSchema.parse(req.body)));
  })
);

perimeterRouter.get(
  "/events",
  wrap(async (req, res) => {
    const status = typeof req.query.status === "string" ? (req.query.status as AlertStatus) : undefined;
    res.json(await prisma.perimeterFenceEvent.findMany({ where: status ? { status } : {}, orderBy: { detectedAt: "desc" }, take: 100 }));
  })
);

perimeterRouter.patch(
  "/events/:id",
  wrap(async (req, res) => {
    const b = z.object({ status: z.nativeEnum(AlertStatus) }).parse(req.body);
    const id = String(req.params.id);
    const found = await prisma.perimeterFenceEvent.findUnique({ where: { id } });
    if (!found) throw new HttpError(404, "Event not found");
    const updated = await prisma.perimeterFenceEvent.update({
      where: { id },
      data: { status: b.status, resolvedAt: b.status === AlertStatus.RESOLVED ? new Date() : null },
    });
    broadcast("perimeter:updated", updated);
    res.json(updated);
  })
);

// Dashboard demo button: "Trigger Fence-Tripping Breach" (server stands in for the sensor).
perimeterRouter.post(
  "/demo/breach",
  demoOnly,
  wrap(async (req, res) => {
    const b = z.object({ sectorCode: z.string().default("LAGOS-PERIM-N"), sensorType: z.nativeEnum(SensorType).default(SensorType.FENCE_TRIPPING) }).parse(req.body ?? {});
    res.status(201).json(await ingestFenceEvent({ sectorCode: b.sectorCode, sensorType: b.sensorType, severity: 4 }));
  })
);
