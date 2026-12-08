import { Router, type Request, type Response, type NextFunction, type RequestHandler } from "express";
import { z } from "zod";
import { FlowDirection, ProductType, SupplierTier } from "@prisma/client";
import { demoOnly, requireRole } from "../middleware/auth";
import { prisma } from "../config/infra";
import * as atc from "../services/atcQueueService";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next: NextFunction) => {
    fn(req, res).catch(next);
  };

export const atcRouter = Router();

// NOTE: JWT auth + RBAC (MD / Supply Chain roles for config) is added in the security step.

const consignmentSchema = z.object({
  reference: z.string().min(3),
  supplierName: z.string().min(2),
  supplierTier: z.nativeEnum(SupplierTier),
  productType: z.nativeEnum(ProductType),
  direction: z.nativeEnum(FlowDirection).default(FlowDirection.INBOUND),
  declaredKg: z.number().positive(),
  facilityCode: z.string().min(1),
  trucks: z
    .array(
      z.object({
        plateNumber: z.string().min(3),
        driverName: z.string().min(2),
        driverPhone: z.string().min(7),
        scheduledSlotTime: z.coerce.date(),
      })
    )
    .min(1),
});

const configSchema = z.object({
  storageModeActive: z.boolean().optional(),
  depotWeight: z.number().int().min(0).max(1000).optional(),
  contractSupplierWeight: z.number().int().min(0).max(1000).optional(),
  spotSupplierWeight: z.number().int().min(0).max(1000).optional(),
  slotGraceMinutes: z.number().int().min(0).max(240).optional(),
  autoReorderEnabled: z.boolean().optional(),
  waitTimeWeightPerMin: z.number().min(0).max(50).optional(),
  stagingReadyBonus: z.number().int().min(0).max(1000).optional(),
  updatedBy: z.string().default("md-console"),
});

atcRouter.get(
  "/queue",
  wrap(async (req, res) => {
    const facility = typeof req.query.facility === "string" ? req.query.facility : undefined;
    res.json(await atc.getQueue(facility));
  })
);

atcRouter.post(
  "/consignments",
  wrap(async (req, res) => {
    res.status(201).json(await atc.registerConsignment(consignmentSchema.parse(req.body)));
  })
);

atcRouter.post(
  "/trucks/:id/check-in",
  wrap(async (req, res) => {
    const gps = z.object({ lat: z.number(), lng: z.number() }).optional().parse(req.body?.gps);
    res.json(await atc.checkInAtStaging(String(req.params.id), gps));
  })
);

atcRouter.post(
  "/trucks/:id/gps",
  wrap(async (req, res) => {
    const b = z.object({ lat: z.number(), lng: z.number(), etaMinutes: z.number().int().min(0) }).parse(req.body);
    res.json(await atc.updateGps(String(req.params.id), b.lat, b.lng, b.etaMinutes));
  })
);

atcRouter.post(
  "/trucks/:id/complete",
  wrap(async (req, res) => {
    await atc.completeTruck(String(req.params.id));
    res.json({ ok: true });
  })
);

atcRouter.post(
  "/consignments/:id/divert",
  wrap(async (req, res) => {
    const b = z
      .object({ splits: z.array(z.object({ facilityCode: z.string(), truckCount: z.number().int().min(1) })).min(1) })
      .parse(req.body);
    res.json(await atc.divertConsignment(String(req.params.id), b.splits));
  })
);

atcRouter.get(
  "/consignments",
  wrap(async (_req, res) => {
    res.json(
      await prisma.consignment.findMany({
        orderBy: { createdAt: "desc" },
        take: 50,
        include: { trucks: { select: { id: true, plateNumber: true, status: true, signalState: true } } },
      })
    );
  })
);

atcRouter.get("/config", wrap(async (_req, res) => void res.json(await atc.getActiveConfig())));

atcRouter.put(
  "/config",
  requireRole("MD", "SUPPLY_CHAIN_MANAGER"),
  wrap(async (req, res) => {
    res.json(await atc.updateConfig(configSchema.parse(req.body)));
  })
);

atcRouter.get(
  "/bays",
  wrap(async (_req, res) => {
    res.json(await prisma.bayCapacity.findMany({ include: { facility: { select: { code: true } } } }));
  })
);

atcRouter.put(
  "/bays",
  requireRole("MD", "SUPPLY_CHAIN_MANAGER"),
  wrap(async (req, res) => {
    const b = z
      .object({ facilityCode: z.string(), productType: z.nativeEnum(ProductType), maxConcurrent: z.number().int().min(0).max(100) })
      .parse(req.body);
    res.json(await atc.setBayCapacity(b.facilityCode, b.productType, b.maxConcurrent));
  })
);

atcRouter.post(
  "/recompute",
  wrap(async (_req, res) => {
    res.json({ changes: await atc.recomputeQueue() });
  })
);

// Demo controls (used by the dashboard's "Simulate Delayed Truck Arrival" button)
atcRouter.post(
  "/demo/delayed-scenario",
  demoOnly,
  wrap(async (req, res) => {
    const b = z
      .object({ facilityCode: z.string().default("LAGOS"), productType: z.nativeEnum(ProductType).default(ProductType.PKC) })
      .parse(req.body ?? {});
    res.status(201).json(await atc.createDelayedScenario(b.facilityCode, b.productType));
  })
);
