import { PrismaClient } from "@prisma/client";
import Redis from "ioredis";
import type { Server as HttpServer } from "http";
import { Server as IOServer } from "socket.io";
import { env } from "./env";
import { ROOMS_BY_ROLE, userFromToken } from "../middleware/auth";

export const prisma = new PrismaClient();
// Redis is optional for now (nothing depends on it yet): no retry storms, no unhandled errors.
export const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true, retryStrategy: () => null });
redis.on("error", () => undefined);

let io: IOServer | null = null;

export function initSocket(server: HttpServer): IOServer {
  io = new IOServer(server, { cors: { origin: "*" } });
  // With login enabled, sockets must present a valid token and are placed in rooms by role.
  io.use((socket, next) => {
    if (env.DEMO_OPEN) return next();
    const user = userFromToken(String(socket.handshake.auth?.token ?? ""));
    if (!user) return next(new Error("unauthorized"));
    socket.data.user = user;
    next();
  });
  io.on("connection", (socket) => {
    if (env.DEMO_OPEN) {
      socket.on("join", (room: string) => socket.join(room));
    } else {
      (ROOMS_BY_ROLE[socket.data.user.role as keyof typeof ROOMS_BY_ROLE] ?? []).forEach((r) => socket.join(r));
    }
  });
  return io;
}

/** Rooms: "gate", "atc", "security", "executive", "weighbridge" */
export function broadcast(event: string, payload: unknown, rooms: string[] = []): void {
  if (!io) return;
  if (rooms.length === 0) {
    io.emit(event, payload);
    return;
  }
  rooms.forEach((r) => io!.to(r).emit(event, payload));
}

/** Creates the HNSW cosine index for facial search. Idempotent. */
export async function ensureVectorIndex(): Promise<void> {
  await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS vector`);
  await prisma.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS visitor_face_hnsw ON "VisitorIdentity" USING hnsw ("faceEmbedding" vector_cosine_ops)`
  );
}
