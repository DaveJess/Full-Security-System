import crypto from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/infra";
import { env } from "../config/env";
import { hashNin, encryptJson } from "../utils/crypto";

export const EMBEDDING_DIM = 512;

// ───────────── Pluggable interfaces (swap in InsightFace / Rekognition / Prembly) ─────────────

export interface FaceEmbeddingExtractor {
  extract(imageBase64: string): Promise<number[]>;
}

export interface NimcVerifyResult {
  verified: boolean;
  similarity: number; // 0..1, live capture vs official NIMC portrait
  fullName?: string;
}

export interface NimcProvider {
  verify(nin: string, imageBase64: string): Promise<NimcVerifyResult>;
}

// ───────────── Dev/demo implementations ─────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function l2Normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

/**
 * Deterministic mock extractor. NOT real face recognition.
 * - Image string "demo:<seed>" -> embedding derived from <seed> (lets the UI simulate
 *   "the same person" scanning again).
 * - Anything else -> derived from a hash of the image bytes (so two different webcam
 *   frames will NOT match; use a real extractor for production).
 */
export class MockEmbeddingExtractor implements FaceEmbeddingExtractor {
  async extract(imageBase64: string): Promise<number[]> {
    const material = imageBase64.startsWith("demo:") ? imageBase64.slice(5) : imageBase64;
    const digest = crypto.createHash("sha256").update(material).digest();
    const rand = mulberry32(digest.readUInt32BE(0));
    const raw = Array.from({ length: EMBEDDING_DIM }, () => rand() * 2 - 1);
    return l2Normalize(raw);
  }
}

/** Mock NIMC: any 11-digit NIN verifies at 0.93 similarity, except NINs ending in 0000 (forced fail). */
export class MockNimcProvider implements NimcProvider {
  async verify(nin: string, imageBase64: string): Promise<NimcVerifyResult> {
    if (!imageBase64) return { verified: false, similarity: 0 };
    if (nin.endsWith("0000")) return { verified: false, similarity: 0.41 };
    return { verified: true, similarity: 0.93 };
  }
}

export function createNimcProvider(): NimcProvider {
  if (env.NIMC_PROVIDER === "mock") return new MockNimcProvider();
  throw new Error(
    `NIMC provider "${env.NIMC_PROVIDER}" has no adapter yet. Implement NimcProvider for it, or set NIMC_PROVIDER=mock.`
  );
}

const extractor: FaceEmbeddingExtractor = new MockEmbeddingExtractor();
const nimc: NimcProvider = createNimcProvider();

// ───────────── Vector helpers ─────────────

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) throw new Error("Embedding dimension mismatch");
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

const toVectorLiteral = (v: number[]): string => `[${v.join(",")}]`;

async function storeEmbedding(visitorId: string, embedding: number[]): Promise<void> {
  const lit = toVectorLiteral(embedding);
  await prisma.$executeRaw(
    Prisma.sql`UPDATE "VisitorIdentity" SET "faceEmbedding" = ${lit}::vector WHERE id = ${visitorId}`
  );
  await prisma.visitorIdentity.update({
    where: { id: visitorId },
    data: { embeddingCipher: encryptJson(embedding), nimcVerified: true, nimcVerifiedAt: new Date() },
  });
}

// ───────────── Public API ─────────────

export type VerifyOutcome =
  | { status: "MATCH_LOCAL"; visitorId: string; similarity: number; latencyMs: number }
  | { status: "VERIFIED_NIMC"; visitorId: string; similarity: number; latencyMs: number }
  | { status: "REJECTED"; visitorId?: string; similarity: number; latencyMs: number; reason: string };

/**
 * 1:1 verification of a claimed NIN.
 * Repeat visitor (already NIMC-verified): local cosine match >= LOCAL_MATCH_THRESHOLD, no external call.
 * First-time visitor: NIMC match >= NIMC_MATCH_THRESHOLD, then the embedding is stored locally.
 */
export async function verifyVisitorIdentity(input: {
  nin: string;
  liveImageBase64: string;
}): Promise<VerifyOutcome> {
  const started = Date.now();
  const elapsed = () => Date.now() - started;

  const identity = await prisma.visitorIdentity.findUnique({ where: { ninHash: hashNin(input.nin) } });
  if (!identity) {
    return { status: "REJECTED", similarity: 0, latencyMs: elapsed(), reason: "NIN_NOT_REGISTERED" };
  }

  const live = await extractor.extract(input.liveImageBase64);

  if (identity.nimcVerified) {
    const lit = toVectorLiteral(live);
    const rows = await prisma.$queryRaw<{ s: number | null }[]>(
      Prisma.sql`SELECT (1 - ("faceEmbedding" <=> ${lit}::vector))::float8 AS s FROM "VisitorIdentity" WHERE id = ${identity.id}`
    );
    const s = rows[0]?.s ?? 0;
    if (s >= env.LOCAL_MATCH_THRESHOLD) {
      return { status: "MATCH_LOCAL", visitorId: identity.id, similarity: s, latencyMs: elapsed() };
    }
    return {
      status: "REJECTED",
      visitorId: identity.id,
      similarity: s,
      latencyMs: elapsed(),
      reason: "FACE_MISMATCH_FOR_KNOWN_NIN",
    };
  }

  const res = await nimc.verify(input.nin, input.liveImageBase64);
  if (res.verified && res.similarity >= env.NIMC_MATCH_THRESHOLD) {
    await storeEmbedding(identity.id, live);
    return { status: "VERIFIED_NIMC", visitorId: identity.id, similarity: res.similarity, latencyMs: elapsed() };
  }
  return {
    status: "REJECTED",
    visitorId: identity.id,
    similarity: res.similarity,
    latencyMs: elapsed(),
    reason: "NIMC_MATCH_BELOW_THRESHOLD",
  };
}

/** 1:N identification (internal checkpoints, no NIN typed). Uses the HNSW cosine index. */
export async function identifyByFace(
  liveImageBase64: string
): Promise<{ visitorId: string; similarity: number } | null> {
  const live = await extractor.extract(liveImageBase64);
  const lit = toVectorLiteral(live);
  const rows = await prisma.$queryRaw<{ id: string; s: number }[]>(
    Prisma.sql`SELECT id, (1 - ("faceEmbedding" <=> ${lit}::vector))::float8 AS s
               FROM "VisitorIdentity"
               WHERE "faceEmbedding" IS NOT NULL
               ORDER BY "faceEmbedding" <=> ${lit}::vector
               LIMIT 1`
  );
  const top = rows[0];
  if (!top || top.s < env.LOCAL_MATCH_THRESHOLD) return null;
  return { visitorId: top.id, similarity: top.s };
}

/** Seed/admin helper: extracts an embedding from an image and stores it as a NIMC-verified identity. */
export async function enrollEmbedding(visitorId: string, liveImageBase64: string): Promise<void> {
  const embedding = await extractor.extract(liveImageBase64);
  await storeEmbedding(visitorId, embedding);
}
