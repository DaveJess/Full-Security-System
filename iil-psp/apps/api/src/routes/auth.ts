import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "../config/infra";
import { env } from "../config/env";
import { demoOnly, signToken } from "../middleware/auth";
import { hashPassword, verifyPassword } from "../utils/password";
import { runSeed } from "../services/demoSeed";
import { strongPassword } from "./users";

export const authRouter = Router();

authRouter.get("/status", (_req, res) => {
  res.json({ demoOpen: env.DEMO_OPEN, demoTools: env.ENABLE_DEMO_TOOLS, hints: env.NODE_ENV !== "production" });
});

// Brute-force protection: 5 failed attempts per IP+email per 10 minutes.
const attempts = new Map<string, { n: number; reset: number }>();

authRouter.post("/login", (req: Request, res: Response, next: NextFunction) => {
  (async () => {
    const { email, password } = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const key = `${req.ip}|${email.toLowerCase()}`;
    const a = attempts.get(key);
    if (a && a.reset > Date.now() && a.n >= 5) {
      res.status(429).json({ error: "TOO_MANY_ATTEMPTS" });
      return;
    }
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !verifyPassword(password, user.passwordHash)) {
      attempts.set(key, { n: a && a.reset > Date.now() ? a.n + 1 : 1, reset: a && a.reset > Date.now() ? a.reset : Date.now() + 10 * 60_000 });
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
    attempts.delete(key);
    const safe = { id: user.id, email: user.email, fullName: user.fullName, role: user.role };
    res.json({ token: signToken(safe), user: safe });
  })().catch(next);
});

authRouter.get("/me", (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "NOT_SIGNED_IN" });
    return;
  }
  res.json(req.user);
});

authRouter.post("/change-password", (req: Request, res: Response, next: NextFunction) => {
  (async () => {
    if (!req.user) {
      res.status(401).json({ error: "AUTH_REQUIRED" });
      return;
    }
    const b = z.object({ currentPassword: z.string().min(1), newPassword: strongPassword }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || !verifyPassword(b.currentPassword, user.passwordHash)) {
      res.status(400).json({ error: "CURRENT_PASSWORD_INCORRECT" });
      return;
    }
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: hashPassword(b.newPassword) } });
    res.json({ ok: true });
  })().catch(next);
});

export const demoRouter = Router();

// Re-runs the seed so a stakeholder demo can be reset without a terminal (takes up to a minute).
demoRouter.post("/reset", demoOnly, (_req: Request, res: Response, next: NextFunction) => {
  runSeed()
    .then((summary) => res.json({ ok: true, summary }))
    .catch(next);
});
