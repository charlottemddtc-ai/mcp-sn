import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Chiffre un secret (clé d'API d'un commerçant) avec AES-256-GCM. CONNECTOR_KEY = 32 octets en base64. */
function key(): Buffer {
  const k = Buffer.from(process.env.CONNECTOR_KEY ?? "", "base64");
  if (k.length !== 32) throw new Error("CONNECTOR_KEY manquante ou invalide (32 octets en base64).");
  return k;
}
export const secretsEnabled = () => Buffer.from(process.env.CONNECTOR_KEY ?? "", "base64").length === 32;

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}

export function decrypt(blob: string): string {
  const [iv, tag, enc] = blob.split(".").map((s) => Buffer.from(s, "base64"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}
