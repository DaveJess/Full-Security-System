import crypto from "crypto";
import { env } from "../config/env";

/** Deterministic, non-reversible NIN hash (HMAC-SHA256 + server pepper). */
export function hashNin(nin: string): string {
  return crypto.createHmac("sha256", env.NIN_HASH_PEPPER).update(nin).digest("hex");
}

/** AES-256-GCM. Output format: base64(iv):base64(tag):base64(ciphertext) */
export function encryptJson(value: unknown): string {
  const key = Buffer.from(env.EMBEDDING_ENC_KEY, "hex");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString("base64")).join(":");
}

export function decryptJson<T>(payload: string): T {
  const [ivB64, tagB64, dataB64] = payload.split(":");
  if (!ivB64 || !tagB64 || !dataB64) throw new Error("Malformed ciphertext");
  const key = Buffer.from(env.EMBEDDING_ENC_KEY, "hex");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]);
  return JSON.parse(dec.toString("utf8")) as T;
}

export function randomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function bookingRef(): string {
  return `VMS-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}
