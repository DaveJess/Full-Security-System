import { Router, type NextFunction, type Request, type Response } from "express";
import { prisma } from "../config/infra";
import { getSitrepSummary } from "../services/sitrepService";

export const alertsRouter = Router();

/** What the alert strip needs. Available to every signed-in user. */
alertsRouter.get("/summary", (_req: Request, res: Response, next: NextFunction) => {
  (async () => {
    const [production, fence] = await Promise.all([
      getSitrepSummary(),
      prisma.perimeterFenceEvent.findMany({ where: { status: { not: "RESOLVED" } }, orderBy: { detectedAt: "desc" }, take: 5 }),
    ]);
    res.json({ production, fence });
  })().catch(next);
});
