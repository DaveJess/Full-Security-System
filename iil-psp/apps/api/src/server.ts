import http from "http"; 
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { env } from "./config/env";
import { ZodError } from "zod";
import { prisma, redis, initSocket, ensureVectorIndex } from "./config/infra";
import { vmsRouter } from "./routes/vms";
import { authRouter, demoRouter } from "./routes/auth";
import { authenticate, moduleGuard, requireAuthUnlessOpen } from "./middleware/auth";
import { usersRouter } from "./routes/users";
import { alertsRouter } from "./routes/alerts";
import { atcRouter } from "./routes/atc";
import { weighbridgeRouter, sitrepRouter } from "./routes/ops";
import { securityRouter, perimeterRouter } from "./routes/security";
import { startGuardScheduler } from "./services/guardService";
import { startAtcScheduler } from "./services/atcQueueService";
import { HttpError, overstaySweep } from "./services/vmsService";

async function main(): Promise<void> {
  const app = express();
  app.use(helmet());
  app.use(cors());

  // Capture raw body: required to verify edge HMAC signatures (Module 4 / Module 2)
  app.use(
    express.json({
      limit: "10mb",
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  app.get("/api/v1/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ok", db: "up", time: new Date().toISOString() });
    } catch {
      res.status(503).json({ status: "degraded", db: "down" });
    }
  }); 

  app.get("/", (req, res) => {
    res.status(200).json({
      success: true,
      message: "App is running",
      status: "Working",
    });
  });

  app.use("/api/v1", authenticate);
  app.use("/api/v1", requireAuthUnlessOpen);
  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/demo", demoRouter);
  app.use("/api/v1/users", usersRouter);
  app.use("/api/v1/alerts", alertsRouter);
  app.use("/api/v1/vms", moduleGuard(["MD", "CSO", "GATE_SECURITY"], (r) => r.path.startsWith("/approve/")), vmsRouter);
  app.use("/api/v1/atc", moduleGuard(["MD", "SUPPLY_CHAIN_MANAGER", "YARD_MARSHAL", "GATE_SECURITY"]), atcRouter);
  app.use("/api/v1/weighbridge", moduleGuard(["MD", "SUPPLY_CHAIN_MANAGER", "PRODUCTION_SUPERVISOR"], (r) => r.method === "POST" && r.path === "/readings"), weighbridgeRouter);
  app.use("/api/v1/sitrep", sitrepRouter);
  app.use("/api/v1/security", moduleGuard(["MD", "CSO"]), securityRouter);
  app.use("/api/v1/perimeter", moduleGuard(["MD", "CSO", "GATE_SECURITY"], (r) => r.method === "POST" && r.path === "/fence-tripping"), perimeterRouter);

  // Module routers are mounted here as they are built:
  //   /api/v1/weighbridge, /api/v1/sitrep   (step 4)
  //   /api/v1/security, /api/v1/perimeter   (step 5)

  // Central error handler (must come after routes)
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: "VALIDATION_ERROR", details: err.flatten().fieldErrors });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "INTERNAL_ERROR" });
  });

  const server = http.createServer(app);
  initSocket(server);

  await redis.connect().catch((e) => console.warn("Redis unavailable:", e.message));
  await ensureVectorIndex();

  startAtcScheduler();
  startGuardScheduler();
  setInterval(() => overstaySweep().catch((e) => console.error("overstay sweep failed", e)), 60_000);

  server.listen(env.PORT, () => console.log(`IIL-PSP API listening on :${env.PORT}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
