import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import type { Order, OrderStatus, Product, Shop } from "./types.js";
import type { DraftLine } from "./providers.js";

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const slug = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "produit";

export interface NewShop {
  name: string; city: string; area: string; hours: string;
  deliveryAreas: string[]; payment?: string[]; contact?: string;
}

export interface OrderEvent { order: Order; shopName: string; contact?: string }

export class Store {
  private db: DatabaseSync;
  /** Appelé après chaque nouvelle demande de commande (pour prévenir le commerçant). */
  onOrderCreated?: (e: OrderEvent) => void;

  constructor(dbFile: string) {
    this.db = new DatabaseSync(dbFile);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS shops (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, area TEXT NOT NULL,
        hours TEXT NOT NULL, delivery_areas TEXT NOT NULL, payment TEXT NOT NULL,
        contact TEXT, token_hash TEXT
      );
      CREATE TABLE IF NOT EXISTS products (
        shop_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
        price INTEGER NOT NULL, unit TEXT NOT NULL, stock INTEGER NOT NULL,
        PRIMARY KEY (shop_id, id)
      );
      CREATE TABLE IF NOT EXISTS drafts (
        id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, source TEXT NOT NULL, lines TEXT NOT NULL,
        rejected INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS connectors (
        shop_id TEXT PRIMARY KEY, type TEXT NOT NULL, url TEXT NOT NULL, auth_enc TEXT,
        last_sync TEXT, last_status TEXT
      );
      CREATE TABLE IF NOT EXISTS webhooks (
        shop_id TEXT PRIMARY KEY, url TEXT NOT NULL, secret TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, items TEXT NOT NULL, total INTEGER NOT NULL,
        delivery_area TEXT NOT NULL, customer_note TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);
  }

  private depth = 0;
  /** Transaction ; si on est déjà dans une transaction, on s'y joint (tout ou rien pour l'ensemble). */
  private tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec("BEGIN");
    this.depth++;
    try { const r = fn(); this.db.exec("COMMIT"); return r; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
    finally { this.depth--; }
  }

  private toShop(r: any): Shop {
    const products = this.db.prepare("SELECT id,name,price,unit,stock FROM products WHERE shop_id=? ORDER BY name").all(r.id) as unknown as Product[];
    return {
      id: r.id, name: r.name, city: r.city, area: r.area, hours: r.hours,
      deliveryAreas: JSON.parse(r.delivery_areas), payment: JSON.parse(r.payment),
      products: products.map((p) => ({ ...p })),
    };
  }

  /** Charge les commerces de démo si la base est vide. */
  seedFromFile(file: string) {
    const count = (this.db.prepare("SELECT COUNT(*) c FROM shops").get() as any).c;
    if (count > 0) return;
    for (const s of JSON.parse(readFileSync(file, "utf8")) as Shop[]) {
      this.db.prepare("INSERT INTO shops (id,name,city,area,hours,delivery_areas,payment) VALUES (?,?,?,?,?,?,?)")
        .run(s.id, s.name, s.city, s.area, s.hours, JSON.stringify(s.deliveryAreas), JSON.stringify(s.payment));
      for (const p of s.products) this.upsertProduct(s.id, p);
    }
  }

  /** Inscrit un commerce. Le jeton secret est renvoyé une seule fois, seul son hash est gardé. */
  createShop(input: NewShop): { shop: Shop; token: string } {
    const id = `${slug(input.name)}-${randomBytes(3).toString("hex")}`;
    const token = randomBytes(24).toString("base64url");
    this.db.prepare("INSERT INTO shops (id,name,city,area,hours,delivery_areas,payment,contact,token_hash) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id, input.name, input.city, input.area, input.hours, JSON.stringify(input.deliveryAreas),
        JSON.stringify(input.payment ?? ["livraison"]), input.contact ?? null, hash(token));
    return { shop: this.getShop(id)!, token };
  }

  /** Génère un nouveau code secret (l'ancien ne marche plus). Réservé à celui qui gère le serveur. */
  rotateToken(shopId: string): string {
    const token = randomBytes(24).toString("base64url");
    const r = this.db.prepare("UPDATE shops SET token_hash=? WHERE id=?").run(hash(token), shopId);
    if (r.changes === 0) throw new Error("Commerce introuvable.");
    return token;
  }

  shopIdFromToken(token: string): string | undefined {
    const r = this.db.prepare("SELECT id FROM shops WHERE token_hash=?").get(hash(token)) as any;
    return r?.id;
  }

  upsertProduct(shopId: string, p: { id?: string; name: string; price: number; unit: string; stock: number }): Product {
    const id = p.id ?? slug(p.name);
    this.db.prepare(`INSERT INTO products (shop_id,id,name,price,unit,stock) VALUES (?,?,?,?,?,?)
      ON CONFLICT(shop_id,id) DO UPDATE SET name=excluded.name, price=excluded.price, unit=excluded.unit, stock=excluded.stock`)
      .run(shopId, id, p.name, p.price, p.unit, p.stock);
    return { id, name: p.name, price: p.price, unit: p.unit, stock: p.stock };
  }

  /** Ajoute ou met à jour plusieurs produits d'un coup (tout ou rien). */
  upsertProducts(shopId: string, list: { name: string; price: number; unit: string; stock: number }[]): number {
    return this.tx(() => { for (const p of list) this.upsertProduct(shopId, p); return list.length; });
  }

  setStock(shopId: string, productId: string, stock: number) {
    const r = this.db.prepare("UPDATE products SET stock=? WHERE shop_id=? AND id=?").run(stock, shopId, productId);
    if (r.changes === 0) throw new Error("Produit introuvable.");
  }

  // --- brouillons (ce que l'IA a lu, en attente de validation) ---
  createDraft(shopId: string, source: string, lines: DraftLine[], rejected: number) {
    const id = randomUUID();
    this.db.prepare("INSERT INTO drafts VALUES (?,?,?,?,?,?,?)")
      .run(id, shopId, source, JSON.stringify(lines), rejected, "en_attente", new Date().toISOString());
    return { id, source, lines, rejected };
  }
  listDrafts(shopId: string) {
    return (this.db.prepare("SELECT * FROM drafts WHERE shop_id=? AND status='en_attente' ORDER BY created_at DESC").all(shopId) as any[])
      .map((r) => ({ id: r.id, source: r.source, lines: JSON.parse(r.lines) as DraftLine[], rejected: r.rejected, createdAt: r.created_at }));
  }
  /** Valide un brouillon (éventuellement corrigé par le commerçant) : les produits sont enregistrés. */
  confirmDraft(shopId: string, id: string, corrected?: DraftLine[]): number {
    return this.tx(() => {
      const d = this.db.prepare("SELECT * FROM drafts WHERE id=? AND shop_id=? AND status='en_attente'").get(id, shopId) as any;
      if (!d) throw new Error("Brouillon introuvable.");
      const n = this.upsertProducts(shopId, corrected ?? JSON.parse(d.lines));
      this.db.prepare("UPDATE drafts SET status='confirme' WHERE id=?").run(id);
      return n;
    });
  }
  discardDraft(shopId: string, id: string) {
    const r = this.db.prepare("UPDATE drafts SET status='annule' WHERE id=? AND shop_id=? AND status='en_attente'").run(id, shopId);
    if (r.changes === 0) throw new Error("Brouillon introuvable.");
  }

  // --- connecteur de flux (un par commerce) ---
  setConnector(shopId: string, c: { type: string; url: string; authEnc?: string }) {
    this.db.prepare(`INSERT INTO connectors (shop_id,type,url,auth_enc) VALUES (?,?,?,?)
      ON CONFLICT(shop_id) DO UPDATE SET type=excluded.type, url=excluded.url, auth_enc=excluded.auth_enc, last_status=NULL`)
      .run(shopId, c.type, c.url, c.authEnc ?? null);
  }
  getConnector(shopId: string) {
    const r = this.db.prepare("SELECT * FROM connectors WHERE shop_id=?").get(shopId) as any;
    return r ? { shopId: r.shop_id as string, type: r.type as string, url: r.url as string, authEnc: r.auth_enc as string | null, lastSync: r.last_sync as string | null, lastStatus: r.last_status as string | null } : undefined;
  }
  listConnectors() {
    return (this.db.prepare("SELECT shop_id FROM connectors").all() as any[]).map((r) => this.getConnector(r.shop_id)!);
  }
  deleteConnector(shopId: string) { this.db.prepare("DELETE FROM connectors WHERE shop_id=?").run(shopId); }
  markSync(shopId: string, status: string) {
    this.db.prepare("UPDATE connectors SET last_sync=?, last_status=? WHERE shop_id=?").run(new Date().toISOString(), status, shopId);
  }

  // --- webhook de commandes (un par commerce) ---
  /** Définit l'adresse du webhook et génère le secret de signature (renvoyé une seule fois à l'appelant). */
  setWebhook(shopId: string, url: string): string {
    const secret = randomBytes(24).toString("base64url");
    this.db.prepare(`INSERT INTO webhooks VALUES (?,?,?) ON CONFLICT(shop_id) DO UPDATE SET url=excluded.url, secret=excluded.secret`).run(shopId, url, secret);
    return secret;
  }
  getWebhook(shopId: string) {
    return this.db.prepare("SELECT url, secret FROM webhooks WHERE shop_id=?").get(shopId) as { url: string; secret: string } | undefined;
  }
  deleteWebhook(shopId: string) { this.db.prepare("DELETE FROM webhooks WHERE shop_id=?").run(shopId); }

  listShops(area?: string): Shop[] {
    const all = (this.db.prepare("SELECT * FROM shops ORDER BY name").all() as any[]).map((r) => this.toShop(r));
    if (!area) return all;
    const a = area.toLowerCase();
    return all.filter((s) => s.area.toLowerCase().includes(a) || s.deliveryAreas.some((d) => d.toLowerCase().includes(a)));
  }

  getShop(id: string): Shop | undefined {
    const r = this.db.prepare("SELECT * FROM shops WHERE id=?").get(id);
    return r ? this.toShop(r) : undefined;
  }

  searchProducts(query: string, area?: string) {
    const q = query.toLowerCase();
    const out: { shop: Shop; product: Product }[] = [];
    for (const shop of this.listShops(area))
      for (const product of shop.products)
        if (product.name.toLowerCase().includes(q)) out.push({ shop, product });
    return out;
  }

  private toOrder(r: any): Order {
    const items = (JSON.parse(r.items) as Order["items"]).map((it) => {
      const p = this.db.prepare("SELECT name FROM products WHERE shop_id=? AND id=?").get(r.shop_id, it.productId) as any;
      return { ...it, name: p?.name };
    });
    return { id: r.id, shopId: r.shop_id, items, total: r.total,
      deliveryArea: r.delivery_area, customerNote: r.customer_note, status: r.status, createdAt: r.created_at };
  }

  /** Crée une DEMANDE de commande. Rien n'est débité : le commerçant doit la valider. */
  createOrderRequest(input: { shopId: string; items: { productId: string; quantity: number }[]; deliveryArea: string; customerNote: string }): Order {
    const shop = this.getShop(input.shopId);
    if (!shop) throw new Error("Commerce introuvable.");
    if (!shop.deliveryAreas.some((d) => d.toLowerCase() === input.deliveryArea.toLowerCase()))
      throw new Error(`Ce commerce ne livre pas à "${input.deliveryArea}".`);
    const items = input.items.map((it) => {
      const p = shop.products.find((x) => x.id === it.productId);
      if (!p) throw new Error(`Produit introuvable : ${it.productId}`);
      if (p.stock < it.quantity) throw new Error(`Stock insuffisant pour "${p.name}" (reste ${p.stock}).`);
      return { productId: p.id, quantity: it.quantity, unitPrice: p.price };
    });
    const order: Order = {
      id: randomUUID(), shopId: shop.id, items,
      total: items.reduce((s, i) => s + i.quantity * i.unitPrice, 0),
      deliveryArea: input.deliveryArea, customerNote: input.customerNote,
      status: "en_attente", createdAt: new Date().toISOString(),
    };
    this.db.prepare("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?)")
      .run(order.id, order.shopId, JSON.stringify(items), order.total, order.deliveryArea, order.customerNote, order.status, order.createdAt);
    if (this.onOrderCreated) {
      const c = this.db.prepare("SELECT contact FROM shops WHERE id=?").get(shop.id) as any;
      try { this.onOrderCreated({ order, shopName: shop.name, contact: c?.contact ?? undefined }); }
      catch (e) { console.error("notification :", (e as Error).message); }
    }
    return order;
  }

  getOrder(id: string): Order | undefined {
    const r = this.db.prepare("SELECT * FROM orders WHERE id=?").get(id);
    return r ? this.toOrder(r) : undefined;
  }

  listOrders(shopId: string): Order[] {
    return (this.db.prepare("SELECT * FROM orders WHERE shop_id=? ORDER BY created_at DESC").all(shopId) as any[]).map((r) => this.toOrder(r));
  }

  /** Le commerçant accepte ou refuse. À l'acceptation, le stock est vérifié puis baissé. */
  decideOrder(shopId: string, orderId: string, decision: Exclude<OrderStatus, "en_attente">): Order {
    return this.tx(() => {
      const o = this.getOrder(orderId);
      if (!o || o.shopId !== shopId) throw new Error("Commande introuvable.");
      if (o.status !== "en_attente") throw new Error("Cette commande a déjà été traitée.");
      if (decision === "acceptee") {
        for (const it of o.items) {
          const p = this.db.prepare("SELECT stock,name FROM products WHERE shop_id=? AND id=?").get(shopId, it.productId) as any;
          if (!p || p.stock < it.quantity) throw new Error(`Stock insuffisant pour "${p?.name ?? it.productId}".`);
        }
        for (const it of o.items)
          this.db.prepare("UPDATE products SET stock=stock-? WHERE shop_id=? AND id=?").run(it.quantity, shopId, it.productId);
      }
      this.db.prepare("UPDATE orders SET status=? WHERE id=?").run(decision, orderId);
      return { ...o, status: decision };
    });
  }
}
