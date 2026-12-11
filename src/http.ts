import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { createServer as createSecureServer, type Server as SecureServer } from "node:https";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Store } from "./store.js";
import { cleanLines, draftLine, type Providers } from "./providers.js";
import { extractAudio, videoTypes } from "./video.js";
import { syncShop } from "./sync.js";
import { encrypt, secretsEnabled } from "./secrets.js";
import type { SafeOptions } from "./netguard.js";
import { buildServer } from "./server.js";

const WEB = join(import.meta.dirname, "..", "web");
const MAX_BODY = 256 * 1024;

const shopSchema = z.object({
  name: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(60),
  area: z.string().trim().min(2).max(60),
  hours: z.string().trim().min(3).max(40),
  deliveryAreas: z.array(z.string().trim().min(2).max(60)).min(1).max(20),
  contact: z.string().trim().max(30).optional(),
});
const productSchema = z.object({
  name: z.string().trim().min(2).max(80),
  price: z.number().int().min(0).max(100_000_000),
  unit: z.string().trim().min(1).max(30),
  stock: z.number().int().min(0).max(1_000_000),
});
const bulkSchema = z.object({ products: z.array(productSchema).min(1).max(500) });
const stockSchema = z.object({ stock: z.number().int().min(0).max(1_000_000) });
const confirmSchema = z.object({ lines: z.array(draftLine).min(1).max(500).optional() }).optional();
const connectorSchema = z.object({
  type: z.enum(["json", "csv"]),
  url: z.string().url().max(500),
  authHeader: z.string().max(500).optional(), // ex : "Bearer abc123", gardé chiffré
});
const webhookSchema = z.object({ url: z.string().url().max(500) });
const textSchema = z.object({ text: z.string().min(3).max(20000) });
const decisionSchema = z.object({ decision: z.enum(["acceptee", "refusee"]) });

function send(res: ServerResponse, code: number, body: unknown, type = "application/json") {
  res.writeHead(code, {
    "content-type": `${type}; charset=utf-8`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
    "cache-control": "no-store",
  });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error("Requête trop grande."), { code: 413 });
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return undefined;
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error("JSON invalide."), { code: 400 }); }
}

async function readRaw(req: IncomingMessage, max: number): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw Object.assign(new Error("Fichier trop grand."), { code: 413 });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });

/** Limiteur simple en mémoire : max `limit` appels par fenêtre et par IP. */
function limiter(limit: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (ip: string) => {
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || h.reset < now) { hits.set(ip, { n: 1, reset: now + windowMs }); return true; }
    return ++h.n <= limit;
  };
}

export interface HttpOptions {
  tls?: TlsOptions;
  providers?: Providers;
  /** Chemin de ffmpeg ; sans lui, l'envoi de vidéos est désactivé. */
  ffmpeg?: string;
  /** Pour les tests : autorise les adresses locales et http dans les appels sortants. */
  net?: Pick<SafeOptions, "allowPrivate" | "allowHttp">;
  maxMediaBytes?: number;
}
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/wav", "audio/x-wav"];

export interface TlsOptions { cert: string | Buffer; key: string | Buffer }

/** Sans `tls` : HTTP simple (local). Avec `tls` : HTTPS. */
export function createHttpServer(store: Store, opts: HttpOptions = {}): Server | SecureServer {
  const { tls, providers = {}, net = {} } = opts;
  const maxMedia = opts.maxMediaBytes ?? 10 * 1024 * 1024;
  const ingestLimit = limiter(30, 3_600_000);
  const apiLimit = limiter(120, 60_000);
  const signupLimit = limiter(5, 3_600_000);

  const auth = (req: IncomingMessage): string | undefined => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    return m ? store.shopIdFromToken(m[1]) : undefined;
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const ip = req.socket.remoteAddress ?? "?";
      const path = url.pathname;

      if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true });
      if (req.method === "GET" && path === "/")
        return send(res, 200, readFileSync(join(WEB, "index.html"), "utf8"), "text/html");
      if (req.method === "GET" && path === "/style.css")
        return send(res, 200, readFileSync(join(WEB, "style.css"), "utf8"), "text/css");
      if (req.method === "GET" && path === "/app.js")
        return send(res, 200, readFileSync(join(WEB, "app.js"), "utf8"), "text/javascript");

      // MCP (sans session : un échange = une requête)
      if (path === "/mcp") {
        if (req.method !== "POST") return send(res, 405, { error: "Utiliser POST." });
        if (!apiLimit(ip)) return send(res, 429, { error: "Trop de requêtes." });
        const body = await readJson(req);
        const server = buildServer(store);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => { transport.close(); server.close(); });
        await server.connect(transport);
        return void (await transport.handleRequest(req, res, body));
      }

      if (!path.startsWith("/api/")) return send(res, 404, { error: "Introuvable." });
      if (!apiLimit(ip)) return send(res, 429, { error: "Trop de requêtes." });

      if (req.method === "POST" && path === "/api/shops") {
        if (!signupLimit(ip)) return send(res, 429, { error: "Trop d'inscriptions depuis cette adresse." });
        const input = shopSchema.parse(await readJson(req));
        const { shop, token } = store.createShop(input);
        return send(res, 201, { shopId: shop.id, token });
      }

      const shopId = auth(req);
      if (!shopId) return send(res, 401, { error: "Jeton manquant ou invalide." });

      if (req.method === "GET" && path === "/api/me") return send(res, 200, store.getShop(shopId));
      if (req.method === "POST" && path === "/api/products") {
        const p = productSchema.parse(await readJson(req));
        return send(res, 201, store.upsertProduct(shopId, p));
      }
      const stockM = /^\/api\/products\/([\w-]+)\/stock$/.exec(path);
      if (req.method === "POST" && stockM) {
        const { stock } = stockSchema.parse(await readJson(req));
        store.setStock(shopId, stockM[1], stock);
        return send(res, 200, { productId: stockM[1], stock });
      }

      // --- Ingestion : photo, audio, vidéo ou texte -> brouillon à valider ---
      const ing = /^\/api\/ingest\/(image|audio|video|text)$/.exec(path);
      if (req.method === "POST" && ing) {
        if (!ingestLimit(shopId)) throw fail(429, "Trop d'envois pour cette heure.");
        const kind = ing[1];
        let result: unknown;
        if (kind === "text") {
          if (!providers.linesFromText) throw fail(501, "Source désactivée : aucune clé d'IA configurée sur ce serveur.");
          const { text } = textSchema.parse(await readJson(req));
          result = await providers.linesFromText(text);
        } else {
          const mime = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
          const allowed = kind === "image" ? IMAGE_TYPES : kind === "audio" ? AUDIO_TYPES : videoTypes;
          if (!allowed.includes(mime)) throw fail(415, `Type de fichier non accepté : ${mime || "inconnu"}.`);
          if (kind === "image" && !providers.linesFromImage) throw fail(501, "Source désactivée : aucune clé d'IA configurée sur ce serveur.");
          if (kind !== "image" && !providers.transcribe) throw fail(501, "Source désactivée : pas de service de transcription configuré.");
          if (kind === "video" && !opts.ffmpeg) throw fail(501, "Source désactivée : ffmpeg n'est pas configuré (FFMPEG_PATH).");
          if (kind !== "image" && !providers.linesFromText) throw fail(501, "Source désactivée : aucune clé d'IA configurée sur ce serveur.");
          const data = await readRaw(req, maxMedia);
          if (!data.length) throw fail(400, "Fichier vide.");
          try {
            if (kind === "image") result = await providers.linesFromImage!(data, mime);
            else {
              const audio = kind === "video" ? await extractAudio(data, mime, opts.ffmpeg!) : data;
              const text = await providers.transcribe!(audio, kind === "video" ? "audio/wav" : mime);
              result = await providers.linesFromText!(text);
            }
          } catch (e) { throw fail(502, (e as Error).message); }
        }
        const { lines, rejected } = cleanLines(result);
        if (!lines.length) throw fail(422, "Rien de lisible n'a été trouvé.");
        return send(res, 201, store.createDraft(shopId, kind, lines, rejected));
      }

      if (req.method === "GET" && path === "/api/drafts") return send(res, 200, store.listDrafts(shopId));
      const dr = /^\/api\/drafts\/([\w-]+)(\/confirm)?$/.exec(path);
      if (dr && req.method === "POST" && dr[2]) {
        const body = confirmSchema.parse(await readJson(req));
        return send(res, 200, { saved: store.confirmDraft(shopId, dr[1], body?.lines) });
      }
      if (dr && req.method === "DELETE" && !dr[2]) { store.discardDraft(shopId, dr[1]); return send(res, 200, { ok: true }); }

      // --- Connecteur de flux (site, CRM, ERP qui publient un JSON ou un CSV) ---
      if (path === "/api/connector") {
        if (req.method === "GET") {
          const c = store.getConnector(shopId);
          return send(res, 200, c ? { type: c.type, url: c.url, hasAuth: !!c.authEnc, lastSync: c.lastSync, lastStatus: c.lastStatus } : null);
        }
        if (req.method === "PUT") {
          const c = connectorSchema.parse(await readJson(req));
          if (!net.allowHttp && !c.url.startsWith("https://")) throw fail(400, "Seules les adresses https sont acceptées.");
          if (c.authHeader && !secretsEnabled()) throw fail(501, "Clé de chiffrement absente (CONNECTOR_KEY) : impossible de garder un accès protégé.");
          store.setConnector(shopId, { type: c.type, url: c.url, authEnc: c.authHeader ? encrypt(c.authHeader) : undefined });
          return send(res, 200, { ok: true });
        }
        if (req.method === "DELETE") { store.deleteConnector(shopId); return send(res, 200, { ok: true }); }
      }
      if (req.method === "POST" && path === "/api/connector/sync") {
        try { return send(res, 200, { result: await syncShop(store, shopId, net) }); }
        catch (e) { throw fail(502, (e as Error).message); }
      }

      // --- Webhook : prévenir le site du commerçant quand une commande arrive ---
      if (path === "/api/webhook") {
        if (req.method === "PUT") {
          const { url } = webhookSchema.parse(await readJson(req));
          if (!net.allowHttp && !url.startsWith("https://")) throw fail(400, "Seules les adresses https sont acceptées.");
          return send(res, 200, { secret: store.setWebhook(shopId, url), note: "Garde ce secret : il ne sera plus affiché." });
        }
        if (req.method === "DELETE") { store.deleteWebhook(shopId); return send(res, 200, { ok: true }); }
      }

      if (req.method === "POST" && path === "/api/products/bulk") {
        const { products } = bulkSchema.parse(await readJson(req));
        return send(res, 201, { saved: store.upsertProducts(shopId, products) });
      }
      if (req.method === "GET" && path === "/api/orders") return send(res, 200, store.listOrders(shopId));
      const m = /^\/api\/orders\/([\w-]+)\/decision$/.exec(path);
      if (req.method === "POST" && m) {
        const { decision } = decisionSchema.parse(await readJson(req));
        return send(res, 200, store.decideOrder(shopId, m[1], decision));
      }
      return send(res, 404, { error: "Introuvable." });
    } catch (e: any) {
      if (e instanceof z.ZodError) return send(res, 400, { error: "Champs invalides.", details: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
      send(res, [400, 413, 415, 422, 429, 501, 502].includes(e.code) ? e.code : 400, { error: e.message ?? "Erreur." });
    }
  };
  return tls ? createSecureServer({ ...tls, minVersion: "TLSv1.2" }, handler) : createServer(handler);
}
