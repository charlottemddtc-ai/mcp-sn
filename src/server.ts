import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "./store.js";

const text = (obj: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(obj, null, 2) }],
});
const fail = (msg: string) => ({
  content: [{ type: "text" as const, text: msg }],
  isError: true,
});

export function buildServer(store: Store): McpServer {
  const server = new McpServer({ name: "mcp-sn", version: "0.1.0" });

  server.registerTool(
    "list_shops",
    {
      description: "Liste les commerces inscrits, éventuellement filtrés par zone de livraison.",
      inputSchema: { area: z.string().max(80).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ area }) =>
      text(
        store.listShops(area).map((s) => ({
          id: s.id, name: s.name, city: s.city, area: s.area,
          hours: s.hours, deliveryAreas: s.deliveryAreas, payment: s.payment,
        })),
      ),
  );

  server.registerTool(
    "search_products",
    {
      description: "Cherche un produit par nom dans tous les commerces (prix en FCFA, stock).",
      inputSchema: { query: z.string().min(2).max(80), area: z.string().max(80).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ query, area }) =>
      text(
        store.searchProducts(query, area).map(({ shop, product }) => ({
          shopId: shop.id, shopName: shop.name, productId: product.id,
          name: product.name, price: product.price, unit: product.unit,
          available: product.stock > 0,
        })),
      ),
  );

  server.registerTool(
    "check_availability",
    {
      description: "Donne prix et disponibilité d'un produit précis chez un commerce.",
      inputSchema: { shopId: z.string().max(80), productId: z.string().max(80) },
      annotations: { readOnlyHint: true },
    },
    async ({ shopId, productId }) => {
      const p = store.getShop(shopId)?.products.find((x) => x.id === productId);
      if (!p) return fail("Produit ou commerce introuvable.");
      return text({ productId: p.id, name: p.name, price: p.price, unit: p.unit, inStock: p.stock > 0, stock: p.stock });
    },
  );

  server.registerTool(
    "create_order_request",
    {
      description:
        "Envoie une DEMANDE de commande à un commerce. Aucun paiement n'est pris : le commerçant doit l'accepter. Paiement à la livraison. Confirmer avec le client avant d'appeler.",
      inputSchema: {
        shopId: z.string().max(80),
        items: z.array(z.object({ productId: z.string().max(80), quantity: z.number().int().min(1).max(100) })).min(1).max(30),
        deliveryArea: z.string().min(2).max(80),
        customerNote: z.string().max(300).default(""),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      try {
        const o = store.createOrderRequest(args);
        return text({ orderId: o.id, status: o.status, total: o.total, currency: "FCFA", message: "Demande envoyée. En attente de validation par le commerçant." });
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  server.registerTool(
    "get_order_status",
    {
      description: "Donne le statut d'une demande de commande (en_attente, acceptee, refusee).",
      inputSchema: { orderId: z.string().max(80) },
      annotations: { readOnlyHint: true },
    },
    async ({ orderId }) => {
      const o = store.getOrder(orderId);
      return o ? text({ orderId: o.id, status: o.status, total: o.total, createdAt: o.createdAt }) : fail("Commande introuvable.");
    },
  );

  return server;
}
