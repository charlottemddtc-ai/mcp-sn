import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Store } from "../store.js";
import { createHttpServer } from "../http.js";

async function setup() {
  const store = new Store(":memory:");
  store.seedFromFile("data/shops.json");
  const http = createHttpServer(store);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
  const api = async (path: string, token?: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: (await r.json()) as any };
  };
  return { client, api, close: () => { client.close(); http.close(); } };
}
const body = (r: any) => r.content[0].text as string;

test("MCP via HTTP : 5 outils", async () => {
  const t = await setup();
  const names = (await t.client.listTools()).tools.map((x) => x.name).sort();
  assert.deepEqual(names, ["check_availability", "create_order_request", "get_order_status", "list_shops", "search_products"]);
  t.close();
});

test("parcours complet : inscription, produit, commande par agent, acceptation, stock", async () => {
  const t = await setup();
  const s = await t.api("/api/shops", undefined, { name: "Chez Awa", city: "Dakar", area: "Medina", hours: "08:00-20:00", deliveryAreas: ["Medina"] });
  assert.equal(s.status, 201);
  const token = s.data.token as string;
  await t.api("/api/products", token, { name: "Savon", price: 300, unit: "pièce", stock: 10 });

  const found = JSON.parse(body(await t.client.callTool({ name: "search_products", arguments: { query: "savon" } })));
  assert.equal(found.length, 1);
  const order = JSON.parse(body(await t.client.callTool({ name: "create_order_request", arguments: {
    shopId: s.data.shopId, items: [{ productId: "savon", quantity: 4 }], deliveryArea: "Medina" } })));
  assert.equal(order.status, "en_attente");
  assert.equal(order.total, 1200);

  const list = await t.api("/api/orders", token);
  assert.equal(list.data.length, 1);
  const d = await t.api(`/api/orders/${order.orderId}/decision`, token, { decision: "acceptee" });
  assert.equal(d.data.status, "acceptee");
  const st = JSON.parse(body(await t.client.callTool({ name: "get_order_status", arguments: { orderId: order.orderId } })));
  assert.equal(st.status, "acceptee");
  const me = await t.api("/api/me", token);
  assert.equal(me.data.products[0].stock, 6);
  const again = await t.api(`/api/orders/${order.orderId}/decision`, token, { decision: "refusee" });
  assert.equal(again.status, 400);
  t.close();
});

test("sécurité : sans jeton ou avec le jeton d'un autre commerce, rien ne passe", async () => {
  const t = await setup();
  assert.equal((await t.api("/api/me")).status, 401);
  assert.equal((await t.api("/api/me", "faux")).status, 401);
  const a = await t.api("/api/shops", undefined, { name: "Boutique A", city: "Dakar", area: "Plateau", hours: "08:00-20:00", deliveryAreas: ["Plateau"] });
  const b = await t.api("/api/shops", undefined, { name: "Boutique B", city: "Dakar", area: "Plateau", hours: "08:00-20:00", deliveryAreas: ["Plateau"] });
  await t.api("/api/products", a.data.token, { name: "Pain", price: 150, unit: "pièce", stock: 5 });
  const o = JSON.parse(body(await t.client.callTool({ name: "create_order_request", arguments: {
    shopId: a.data.shopId, items: [{ productId: "pain", quantity: 1 }], deliveryArea: "Plateau" } })));
  const hack = await t.api(`/api/orders/${o.orderId}/decision`, b.data.token, { decision: "acceptee" });
  assert.equal(hack.status, 400);
  assert.equal((await t.api("/api/shops", undefined, { name: "x" })).status, 400);
  t.close();
});

test("refuse stock insuffisant et zone non livrée", async () => {
  const t = await setup();
  const a: any = await t.client.callTool({ name: "create_order_request", arguments: {
    shopId: "boutique-demo-1", items: [{ productId: "sucre-1kg", quantity: 1 }], deliveryArea: "Parcelles Assainies" } });
  assert.equal(a.isError, true);
  const b: any = await t.client.callTool({ name: "create_order_request", arguments: {
    shopId: "boutique-demo-1", items: [{ productId: "riz-5kg", quantity: 1 }], deliveryArea: "Saint-Louis" } });
  assert.equal(b.isError, true);
  t.close();
});
