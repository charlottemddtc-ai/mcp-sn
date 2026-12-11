import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { lookup as dnsLookup } from "node:dns";
import { BlockList, isIP } from "node:net";

// Adresses qu'un serveur ne doit jamais appeler à la demande d'un commerçant (protection SSRF).
const blocked = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(ip, bits, "ipv4");
for (const [ip, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const)
  blocked.addSubnet(ip, bits, "ipv6");

export function isBlockedAddress(addr: string): boolean {
  const v4mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (v4mapped) addr = v4mapped[1];
  const fam = isIP(addr);
  if (!fam) return true;
  return blocked.check(addr, fam === 4 ? "ipv4" : "ipv6");
}

export interface SafeOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string | Buffer;
  maxBytes?: number;
  timeoutMs?: number;
  /** Pour les tests et le développement local seulement. */
  allowPrivate?: boolean;
  allowHttp?: boolean;
}

/**
 * Appel sortant sécurisé : https seulement, adresse vérifiée au moment de la connexion
 * (donc pas de détour par un DNS piégé), pas de redirection, taille et durée limitées.
 */
export function safeRequest(rawUrl: string, o: SafeOptions = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try { url = new URL(rawUrl); } catch { return reject(new Error("Adresse invalide.")); }
    if (url.protocol !== "https:" && !(o.allowHttp && url.protocol === "http:"))
      return reject(new Error("Seules les adresses https sont acceptées."));
    if (url.username || url.password) return reject(new Error("Adresse avec identifiants refusée."));
    // Une adresse IP écrite directement dans l'URL ne passe pas par la résolution DNS : on la vérifie ici.
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (!o.allowPrivate && isIP(literal) && isBlockedAddress(literal)) return reject(new Error("Adresse interne refusée."));
    const max = o.maxBytes ?? 2 * 1024 * 1024;
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method: o.method ?? "GET",
      headers: { "user-agent": "mcp-sn", ...o.headers },
      timeout: o.timeoutMs ?? 15_000,
      lookup: (host: string, opts: any, cb: any) => {
        dnsLookup(host, { ...opts, all: false }, (err, address, family) => {
          if (err) return cb(err, "", 4);
          if (!o.allowPrivate && isBlockedAddress(address as string))
            return cb(new Error("Adresse interne refusée."), "", 4);
          cb(null, address as string, family as number);
        });
      },
    } as any, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
        res.resume(); return reject(new Error("Redirection refusée."));
      }
      let size = 0; const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > max) { req.destroy(new Error("Réponse trop grande.")); return; }
        chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("timeout", () => req.destroy(new Error("Délai dépassé.")));
    req.on("error", reject);
    if (o.body) req.write(o.body);
    req.end();
  });
}
