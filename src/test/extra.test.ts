import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../store.js";
import { whatsappNotifier } from "../notifier.js";

function shopWithContact(store: Store, contact?: string) {
  const { shop, token } = store.createShop({ name: "Chez Test", city: "Dakar", area: "Medina", hours: "08:00-20:00", deliveryAreas: ["Medina"], contact });
  store.upsertProduct(shop.id, { name: "Pain", price: 150, unit: "pièce", stock: 5 });
  return { shop, token };
}
const order = (store: Store, shopId: string) =>
  store.createOrderRequest({ shopId, items: [{ productId: "pain", quantity: 2 }], deliveryArea: "Medina", customerNote: "" });

test("WhatsApp : envoie un message avec le jeton de l'environnement, sans données du client", async () => {
  const calls: any[] = [];
  const fakeFetch = (async (url: string, init: any) => { calls.push({ url, init }); return { ok: true, status: 200 }; }) as any;
  const notify = whatsappNotifier({ token: "tok", phoneId: "123", apiBase: "http://fake", fetchFn: fakeFetch });
  const store = new Store(":memory:");
  store.onOrderCreated = (e) => void notify(e);
  const { shop } = shopWithContact(store, "+221 77 000 00 00");
  order(store, shop.id);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://fake/123/messages");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.to, "221770000000");
  assert.match(body.text.body, /300 FCFA/);
});

test("WhatsApp : sans numéro, rien n'est envoyé ; un échec n'empêche pas la commande", async () => {
  let n = 0;
  const failing = (async () => { n++; throw new Error("réseau"); }) as any;
  const notify = whatsappNotifier({ token: "t", phoneId: "1", fetchFn: failing });
  const store = new Store(":memory:");
  store.onOrderCreated = (e) => void notify(e);
  const a = shopWithContact(store);
  order(store, a.shop.id);
  assert.equal(n, 0);
  const b = shopWithContact(store, "+221770000000");
  const o = order(store, b.shop.id);
  assert.equal(o.status, "en_attente");
});

test("code secret perdu : le nouveau marche, l'ancien non", () => {
  const store = new Store(":memory:");
  const { shop, token } = shopWithContact(store);
  const fresh = store.rotateToken(shop.id);
  assert.equal(store.shopIdFromToken(token), undefined);
  assert.equal(store.shopIdFromToken(fresh), shop.id);
  assert.throws(() => store.rotateToken("inconnu"));
});

test("les commandes listées donnent le nom du produit", () => {
  const store = new Store(":memory:");
  const { shop } = shopWithContact(store);
  order(store, shop.id);
  assert.equal(store.listOrders(shop.id)[0].items[0].name, "Pain");
});

test("import en masse : tout ou rien", () => {
  const store = new Store(":memory:");
  const { shop } = shopWithContact(store);
  assert.equal(store.upsertProducts(shop.id, [
    { name: "Riz", price: 400, unit: "kg", stock: 9 }, { name: "Sucre", price: 700, unit: "kg", stock: 3 },
  ]), 2);
  assert.equal(store.getShop(shop.id)!.products.length, 3);
  assert.throws(() => store.upsertProducts(shop.id, [
    { name: "Bon", price: 1, unit: "u", stock: 1 }, { name: "Mauvais", price: NaN as any, unit: "u", stock: 1 },
  ]));
  assert.equal(store.getShop(shop.id)!.products.length, 3);
});
