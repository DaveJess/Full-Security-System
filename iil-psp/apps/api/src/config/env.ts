import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  JWT_SECRET: z.string().min(32),
  EDGE_SECRET_KEY: z.string().min(32),
  NIN_HASH_PEPPER: z.string().min(32),
  EMBEDDING_ENC_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "must be 32 bytes as 64 hex chars"),
  NIMC_MATCH_THRESHOLD: z.coerce.number().min(0).max(1).default(0.85),
  LOCAL_MATCH_THRESHOLD: z.coerce.number().min(0).max(1).default(0.88),
  DEMO_OPEN: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  ENABLE_DEMO_TOOLS: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  NIMC_PROVIDER: z.enum(["mock", "prembly"]).default("mock"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
