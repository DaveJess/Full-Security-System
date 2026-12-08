import { Router, type Request, type Response, type NextFunction, type RequestHandler } from "express";
import { z } from "zod";
import { ScanDirection } from "@prisma/client";
import { prisma } from "../config/infra";
import * as vms from "../services/vmsService";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next: NextFunction) => {
    fn(req, res).catch(next);
  };

const nin = z.string().regex(/^\d{11}$/, "NIN must be 11 digits");

const bookingSchema = z.object({
  fullName: z.string().min(2),
  phone: z.string().min(7),
  email: z.string().email().optional(),
  company: z.string().optional(),
  nin,
  hostStaffId: z.string().min(1),
  hostName: z.string().min(2),
  facilityCode: z.string().min(1),
  allowedZones: z.array(z.string()).default([]),
  purpose: z.string().min(2),
  slotTime: z.coerce.date(),
  isWalkIn: z.boolean().default(false),
});

const gateSchema = z.object({
  bookingRef: z.string().min(4),
  nin,
  liveImageBase64: z.string().min(4),
  zoneCode: z.string().min(1),
});

const checkpointSchema = z.object({
  zoneCode: z.string().min(1),
  direction: z.nativeEnum(ScanDirection),
  liveImageBase64: z.string().min(4),
});

export const vmsRouter = Router();

// NOTE: JWT auth + RBAC middleware is added in a later step; routes are open for now.

vmsRouter.post(
  "/bookings",
  wrap(async (req, res) => {
    const input = bookingSchema.parse(req.body);
    const result = await vms.createBooking(input);
    res.status(201).json({
      bookingRef: result.slot.bookingRef,
      status: result.slot.status,
      approvalToken: result.slot.approvalToken, // in production this goes to the host by SMS/email only
      visitor: result.visitor,
    });
  })
);

vmsRouter.get(
  "/bookings",
  wrap(async (req, res) => {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const rows = await prisma.visitSlot.findMany({
      where: status ? { status: status as never } : {},
      include: { visitor: { select: { fullName: true, phone: true, company: true, nimcVerified: true } } },
      orderBy: { slotTime: "desc" },
      take: 100,
    });
    res.json(rows.map(({ approvalToken: _t, ...rest }) => rest));
  })
);

vmsRouter.post(
  "/approve/:token",
  wrap(async (req, res) => {
    const { decision } = z.object({ decision: z.enum(["approve", "reject"]) }).parse(req.body);
    const updated = await vms.decideApproval(String(req.params.token), decision === "approve");
    res.json({ bookingRef: updated.bookingRef, status: updated.status });
  })
);

vmsRouter.post(
  "/gate/verify",
  wrap(async (req, res) => {
    const input = gateSchema.parse(req.body);
    res.json(await vms.gateVerify(input));
  })
);

vmsRouter.post(
  "/checkpoint/scan",
  wrap(async (req, res) => {
    const input = checkpointSchema.parse(req.body);
    res.json(await vms.checkpointScan(input));
  })
);

vmsRouter.get(
  "/overstays",
  wrap(async (_req, res) => {
    const rows = await vms.listOverstays();
    res.json(rows.map(({ approvalToken: _t, ...rest }) => rest));
  })
);

vmsRouter.get(
  "/scans",
  wrap(async (_req, res) => {
    res.json(
      await prisma.checkpointScan.findMany({
        orderBy: { scannedAt: "desc" },
        take: 100,
        include: { zone: { select: { code: true, name: true } } },
      })
    );
  })
);

// Host console: approve/reject by booking reference (the emailed link uses /approve/:token).
// NOTE: open until JWT/RBAC lands; must then be restricted to the booking's host.
vmsRouter.post(
  "/bookings/:ref/decision",
  wrap(async (req, res) => {
    const { decision } = z.object({ decision: z.enum(["approve", "reject"]) }).parse(req.body);
    const slot = await prisma.visitSlot.findUnique({ where: { bookingRef: String(req.params.ref) } });
    if (!slot) throw new vms.HttpError(404, "Booking not found");
    const updated = await vms.decideApproval(slot.approvalToken, decision === "approve");
    res.json({ bookingRef: updated.bookingRef, status: updated.status });
  })
);
