import jwt from "jsonwebtoken";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { UserRole } from "@prisma/client";
import { env } from "../config/env";

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ id: user.id, email: user.email, fullName: user.fullName, role: user.role }, env.JWT_SECRET, { expiresIn: "12h" });
}

/** Attaches req.user when a valid Bearer token is present. Never rejects by itself. */
export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const header = req.header("authorization");
  if (header?.startsWith("Bearer ")) {
    try {
      req.user = jwt.verify(header.slice(7), env.JWT_SECRET) as unknown as AuthUser;
    } catch {
      /* invalid or expired token: treated as not signed in */
    }
  }
  next();
}

/** When DEMO_OPEN=false, every API call needs a login except health, login, edge-signed ingestion and host approval links. */
export function requireAuthUnlessOpen(req: Request, res: Response, next: NextFunction): void {
  if (env.DEMO_OPEN || req.user) return next();
  const p = req.path;
  if (p === "/health" || p === "/auth/login" || p === "/auth/status") return next();
  if (req.method === "POST" && (p === "/weighbridge/readings" || p === "/perimeter/fence-tripping")) return next();
  if (p.startsWith("/vms/approve/")) return next();
  res.status(401).json({ error: "AUTH_REQUIRED" });
}

export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req, res, next) => {
    if (env.DEMO_OPEN) return next();
    if (!req.user) {
      res.status(401).json({ error: "AUTH_REQUIRED" });
      return;
    }
    if (req.user.role === "ADMIN" || roles.includes(req.user.role)) return next();
    res.status(403).json({ error: "FORBIDDEN", required: roles });
  };
}

/** Module-level access: only the listed roles (and ADMIN) may use the whole router. `exempt` lets machine endpoints through. */
export function moduleGuard(roles: UserRole[], exempt?: (req: Request) => boolean): RequestHandler {
  return (req, res, next) => {
    if (env.DEMO_OPEN || exempt?.(req)) return next();
    if (!req.user) {
      res.status(401).json({ error: "AUTH_REQUIRED" });
      return;
    }
    if (req.user.role === "ADMIN" || roles.includes(req.user.role)) return next();
    res.status(403).json({ error: "FORBIDDEN", required: roles });
  };
}

/** Simulators and reset: MD/ADMIN only, and only while ENABLE_DEMO_TOOLS=true. */
export const demoOnly: RequestHandler = (req, res, next) => {
  if (!env.ENABLE_DEMO_TOOLS) {
    res.status(404).json({ error: "NOT_FOUND" });
    return;
  }
  requireRole("MD")(req, res, next);
};

export function userFromToken(token: string): AuthUser | null {
  try {
    return jwt.verify(token, env.JWT_SECRET) as unknown as AuthUser;
  } catch {
    return null;
  }
}

const ALL_ROOMS = ["gate", "atc", "security", "executive", "weighbridge"];
export const ROOMS_BY_ROLE: Record<UserRole, string[]> = {
  MD: ALL_ROOMS,
  ADMIN: ALL_ROOMS,
  CSO: ["gate", "security", "executive"],
  SUPPLY_CHAIN_MANAGER: ["atc", "weighbridge", "executive"],
  PRODUCTION_SUPERVISOR: ["weighbridge", "atc"],
  GATE_SECURITY: ["gate", "atc", "security"],
  YARD_MARSHAL: ["atc", "gate"],
};
