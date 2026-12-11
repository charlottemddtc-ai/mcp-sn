import { createHmac } from "node:crypto";
import type { OrderEvent, Store } from "./store.js";
import { safeRequest, type SafeOptions } from "./netguard.js";

export type Notify = (e: OrderEvent) => void | Promise<void>;

const summary = (e: OrderEvent) =>
  `Nouvelle demande de commande pour ${e.shopName} : ${e.order.total} FCFA, livraison ${e.order.deliveryArea}. Ouvre ton espace commerçant pour accepter ou refuser.`;

/** Par défaut : écrit une ligne dans les logs du serveur. N'envoie rien à l'extérieur. */
export const consoleNotifier: Notify = (e) => {
  console.error(`[commande] ${e.shopName} : ${e.order.total} FCFA (${e.order.id})`);
};

/**
 * Envoie un message WhatsApp au commerçant via l'API WhatsApp Business Cloud.
 * Le jeton vient de l'environnement, jamais du code. Un échec d'envoi ne bloque jamais la commande.
 * Note : hors de la fenêtre de 24 h, WhatsApp impose un modèle de message approuvé (template).
 */
export function whatsappNotifier(opts: {
  token: string; phoneId: string; apiBase?: string; fetchFn?: typeof fetch;
}): Notify {
  const base = opts.apiBase ?? "https://graph.facebook.com/v21.0";
  const doFetch = opts.fetchFn ?? fetch;
  return async (e) => {
    const to = (e.contact ?? "").replace(/\D/g, "");
    if (to.length < 8) return; // pas de numéro valide : on ne fait rien
    try {
      const r = await doFetch(`${base}/${encodeURIComponent(opts.phoneId)}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.token}`, "content-type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: summary(e) } }),
      });
      if (!r.ok) console.error(`WhatsApp : échec d'envoi (HTTP ${r.status})`);
    } catch (err) {
      console.error("WhatsApp : échec d'envoi :", (err as Error).message);
    }
  };
}

/** Choisit le notifieur selon l'environnement. */
export function notifierFromEnv(env = process.env): Notify {
  if (env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID)
    return whatsappNotifier({ token: env.WHATSAPP_TOKEN, phoneId: env.WHATSAPP_PHONE_ID });
  return consoleNotifier;
}

/**
 * Prévient le site ou l'ERP du commerçant (webhook signé). Le corps est signé en HMAC-SHA256 avec le
 * secret du commerçant : en-tête `x-mcpsn-signature: sha256=<hex>`. Le site répond ensuite par l'API
 * (accepter, refuser, mettre le stock à 0).
 */
export function webhookNotifier(store: Store, net: Pick<SafeOptions, "allowPrivate" | "allowHttp"> = {}): Notify {
  return async (e) => {
    const hook = store.getWebhook(e.order.shopId);
    if (!hook) return;
    const body = JSON.stringify({
      event: "order.created",
      order: {
        id: e.order.id, total: e.order.total, currency: "FCFA", deliveryArea: e.order.deliveryArea,
        note: e.order.customerNote, createdAt: e.order.createdAt,
        items: e.order.items.map((i) => ({ productId: i.productId, quantity: i.quantity, unitPrice: i.unitPrice })),
      },
    });
    const sig = "sha256=" + createHmac("sha256", hook.secret).update(body).digest("hex");
    try {
      const r = await safeRequest(hook.url, { ...net, method: "POST", body, maxBytes: 64 * 1024,
        headers: { "content-type": "application/json", "x-mcpsn-signature": sig } });
      if (r.status >= 300) console.error(`Webhook : le site a répondu HTTP ${r.status}`);
    } catch (err) {
      console.error("Webhook : échec :", (err as Error).message);
    }
  };
}

/** Enchaîne plusieurs notifieurs ; un échec de l'un ne bloque pas les autres. */
export const all = (...ns: Notify[]): Notify => async (e) => {
  await Promise.allSettled(ns.map((n) => Promise.resolve().then(() => n(e))));
};
