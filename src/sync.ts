import type { Store } from "./store.js";
import { safeRequest, type SafeOptions } from "./netguard.js";
import { cleanLines } from "./providers.js";
import { decrypt } from "./secrets.js";

const pick = (row: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) if (row[k] !== undefined && row[k] !== "") return row[k];
  return undefined;
};
const num = (v: unknown) => (v === undefined ? undefined : Number(String(v).replace(/\s/g, "").replace(",", ".")));

/** Accepte des noms de champs courants (français ou anglais). */
function normalize(row: Record<string, unknown>) {
  const r: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) r[k.toLowerCase().trim()] = v;
  const price = num(pick(r, ["price", "prix"]));
  const stock = num(pick(r, ["stock", "quantity", "quantite", "quantité", "qty"]));
  return {
    name: pick(r, ["name", "nom", "title", "produit"]),
    price: price === undefined ? undefined : Math.round(price),
    unit: pick(r, ["unit", "unite", "unité"]) ?? "pièce",
    stock: stock === undefined ? 0 : Math.round(stock),
  };
}

export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const sep = [";", "\t", ","].map((s) => [s, lines[0].split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const cut = (l: string) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
  const head = cut(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(cut(l).map((c, i) => [head[i] ?? `c${i}`, c])));
}

export function parseFeed(type: string, body: string) {
  let rows: Record<string, unknown>[];
  if (type === "csv") rows = parseCsv(body);
  else {
    const data = JSON.parse(body);
    rows = Array.isArray(data) ? data : Array.isArray(data?.products) ? data.products : [];
  }
  return cleanLines(rows.map(normalize));
}

/** Relit le flux du commerçant et met son catalogue à jour. Renvoie un court résumé. */
export async function syncShop(store: Store, shopId: string, net: Pick<SafeOptions, "allowPrivate" | "allowHttp"> = {}): Promise<string> {
  const c = store.getConnector(shopId);
  if (!c) throw new Error("Aucun connecteur configuré.");
  let status: string;
  try {
    const headers: Record<string, string> = {};
    if (c.authEnc) headers.authorization = decrypt(c.authEnc);
    const res = await safeRequest(c.url, { ...net, headers, maxBytes: 5 * 1024 * 1024 });
    if (res.status !== 200) throw new Error(`Le site a répondu HTTP ${res.status}.`);
    const { lines, rejected } = parseFeed(c.type, res.body);
    if (!lines.length) throw new Error("Aucun produit lisible dans le flux.");
    store.upsertProducts(shopId, lines);
    status = `ok : ${lines.length} produits${rejected ? `, ${rejected} lignes ignorées` : ""}`;
  } catch (e) {
    status = `erreur : ${(e as Error).message}`;
    store.markSync(shopId, status);
    throw e;
  }
  store.markSync(shopId, status);
  return status;
}

/** Lance la synchronisation de tous les connecteurs à intervalle régulier. */
export function startSyncLoop(store: Store, minutes: number, net: Pick<SafeOptions, "allowPrivate" | "allowHttp"> = {}) {
  if (minutes <= 0) return undefined;
  const t = setInterval(async () => {
    for (const c of store.listConnectors()) {
      try { await syncShop(store, c.shopId, net); } catch { /* l'erreur est gardée dans last_status */ }
    }
  }, minutes * 60_000);
  t.unref();
  return t;
}
