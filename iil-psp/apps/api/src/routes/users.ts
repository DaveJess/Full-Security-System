import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "../config/infra";
import { requireRole } from "../middleware/auth";
import { hashPassword } from "../utils/password";
import { HttpError } from "../services/vmsService";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next: NextFunction) => {
    fn(req, res).catch(next);
  };

export const strongPassword = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .regex(/[A-Za-z]/, "Password needs a letter")
  .regex(/\d/, "Password needs a number");

export const usersRouter = Router();
usersRouter.use(requireRole()); // ADMIN only

const publicFields = { id: true, email: true, fullName: true, role: true, createdAt: true } as const;

async function adminCount(): Promise<number> {
  return prisma.user.count({ where: { role: UserRole.ADMIN } });
}

usersRouter.get("/", wrap(async (_req, res) => void res.json(await prisma.user.findMany({ select: publicFields, orderBy: { createdAt: "asc" } }))));

usersRouter.post(
  "/",
  wrap(async (req, res) => {
    const b = z.object({ email: z.string().email(), fullName: z.string().min(2), role: z.nativeEnum(UserRole), password: strongPassword }).parse(req.body);
    const email = b.email.toLowerCase();
    if (await prisma.user.findUnique({ where: { email } })) throw new HttpError(409, "A user with that email already exists");
    const u = await prisma.user.create({ data: { email, fullName: b.fullName, role: b.role, passwordHash: hashPassword(b.password) }, select: publicFields });
    res.status(201).json(u);
  })
);

usersRouter.patch(
  "/:id",
  wrap(async (req, res) => {
    const b = z.object({ fullName: z.string().min(2).optional(), role: z.nativeEnum(UserRole).optional() }).parse(req.body);
    const id = String(req.params.id);
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw new HttpError(404, "User not found");
    if (b.role && target.role === UserRole.ADMIN && b.role !== UserRole.ADMIN && (await adminCount()) <= 1) throw new HttpError(409, "Cannot demote the last admin");
    res.json(await prisma.user.update({ where: { id }, data: b, select: publicFields }));
  })
);

usersRouter.post(
  "/:id/reset-password",
  wrap(async (req, res) => {
    const b = z.object({ password: strongPassword }).parse(req.body);
    const id = String(req.params.id);
    if (!(await prisma.user.findUnique({ where: { id } }))) throw new HttpError(404, "User not found");
    await prisma.user.update({ where: { id }, data: { passwordHash: hashPassword(b.password) } });
    res.json({ ok: true });
  })
);

usersRouter.delete(
  "/:id",
  wrap(async (req, res) => {
    const id = String(req.params.id);
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw new HttpError(404, "User not found");
    if (req.user?.id === id) throw new HttpError(409, "You cannot delete your own account");
    if (target.role === UserRole.ADMIN && (await adminCount()) <= 1) throw new HttpError(409, "Cannot delete the last admin");
    await prisma.user.delete({ where: { id } });
    res.json({ ok: true });
  })
);
