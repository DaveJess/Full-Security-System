import crypto from "crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env";

export function signBody(raw: Buffer | string): string {
  return crypto.createHmac("sha256", env.EDGE_SECRET_KEY).update(raw).digest("hex");
}

/**
 * Verifies X-Edge-Signature = HMAC-SHA256(rawBody, EDGE_SECRET_KEY).
 * Unsigned or tampered payloads are rejected with 401 before any business logic runs.
 */
export function verifyEdgeSignature(req: Request, res: Response, next: NextFunction): void {
  const provided = req.header("X-Edge-Signature");
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!provided || !raw) {
    res.status(401).json({ error: "MISSING_EDGE_SIGNATURE" });
    return;
  }
  const expected = signBody(raw);
  const a = Buffer.from(provided.toLowerCase(), "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({ error: "INVALID_EDGE_SIGNATURE" });
    return;
  }
  res.locals.edgeSignature = expected;
  next();
}
