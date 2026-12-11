const $ = (id) => document.getElementById(id);
let token = localStorage.getItem("mcpsn_token") || "";

function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
const STATUS = { en_attente: "En attente", acceptee: "Acceptée", refusee: "Refusée" };
function say(text) { $("msg").textContent = text || ""; }

async function api(path, method = "GET", body) {
  const r = await fetch(path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error([data.error, ...(data.details || [])].filter(Boolean).join(" - ") || "Erreur " + r.status);
  return data;
}

function show(loggedIn) {
  $("guest").classList.toggle("hidden", loggedIn);
  $("shop").classList.toggle("hidden", !loggedIn);
  $("logout").classList.toggle("hidden", !loggedIn);
}

async function load() {
  if (!token) return show(false);
  try {
    const shop = await api("/api/me");
    $("shopname").textContent = shop.name;
    const list = $("products");
    list.replaceChildren(...shop.products.map((p) =>
      node("div", `${p.name} - ${p.price} FCFA / ${p.unit} - stock : ${p.stock}`, "card")));
    if (!shop.products.length) list.replaceChildren(node("p", "Aucun produit pour l'instant. Ajoutes-en plus bas, un par un ou en collant une liste."));
    const orders = await api("/api/orders");
    const box = $("orders");
    box.replaceChildren(...orders.map((o) => {
      const c = node("div", undefined, "card " + o.status);
      c.append(node("div", STATUS[o.status] || o.status, "state"));
      c.append(node("div", `${o.total} FCFA`, "total"));
      c.append(node("div", new Date(o.createdAt).toLocaleString("fr-FR"), "when"));
      c.append(node("div", "Livraison : " + o.deliveryArea));
      for (const it of o.items) c.append(node("div", `${it.quantity} x ${it.name || it.productId} (${it.unitPrice} FCFA)`));
      if (o.customerNote) c.append(node("div", "Note : " + o.customerNote));
      if (o.status === "en_attente") {
        for (const [d, label] of [["acceptee", "Accepter"], ["refusee", "Refuser"]]) {
          const b = node("button", label, d);
          b.onclick = async () => {
            try { await api(`/api/orders/${o.id}/decision`, "POST", { decision: d }); say(); load(); }
            catch (e) { say(e.message); }
          };
          c.append(b);
        }
      }
      return c;
    }));
    if (!orders.length) box.replaceChildren(node("p", "Aucune commande pour l'instant."));
    show(true);
  } catch (e) {
    token = ""; localStorage.removeItem("mcpsn_token"); show(false); say(e.message);
  }
}

$("signup").onsubmit = async (ev) => {
  ev.preventDefault(); say();
  const f = new FormData(ev.target);
  try {
    const r = await api("/api/shops", "POST", {
      name: f.get("name"), city: f.get("city"), area: f.get("area"), hours: f.get("hours"),
      deliveryAreas: String(f.get("deliveryAreas")).split(",").map((s) => s.trim()).filter(Boolean),
      contact: f.get("contact") || undefined,
    });
    token = r.token; localStorage.setItem("mcpsn_token", token);
    const t = $("newtoken");
    t.textContent = "Ton code secret (note-le, il ne sera plus affiché) : " + token;
    t.classList.remove("hidden");
    await load();
  } catch (e) { say(e.message); }
};

$("login").onsubmit = async (ev) => {
  ev.preventDefault(); say();
  token = new FormData(ev.target).get("token").trim();
  localStorage.setItem("mcpsn_token", token);
  await load();
};

$("addproduct").onsubmit = async (ev) => {
  ev.preventDefault(); say();
  const f = new FormData(ev.target);
  try {
    await api("/api/products", "POST", { name: f.get("name"), price: Number(f.get("price")), unit: f.get("unit"), stock: Number(f.get("stock")) });
    ev.target.reset(); await load();
  } catch (e) { say(e.message); }
};

// Import en masse : une ligne par produit, séparateur ; ou tabulation (copier depuis Excel).
function parseList(text) {
  const products = [], errors = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const c = line.split(/;|\t/).map((x) => x.trim());
    const price = Number(c[1]), stock = Number(c[3] ?? 0);
    if (i === 0 && Number.isNaN(price)) return; // ligne d'en-têtes
    if (c.length < 2 || !c[0] || !Number.isInteger(price) || price < 0 || !Number.isInteger(stock) || stock < 0)
      return errors.push("ligne " + (i + 1) + " : « " + line.slice(0, 40) + " »");
    products.push({ name: c[0], price, unit: c[2] || "pièce", stock });
  });
  return { products, errors };
}

$("bulk").onsubmit = async (ev) => {
  ev.preventDefault(); say();
  const f = new FormData(ev.target);
  let text = String(f.get("list") || "");
  const file = f.get("file");
  if (file && file.size) text += "\n" + await file.text();
  const { products, errors } = parseList(text);
  if (errors.length) return say("À corriger, format nom ; prix ; unité ; stock : " + errors.slice(0, 3).join(" / "));
  if (!products.length) return say("Rien à importer.");
  try {
    await api("/api/products/bulk", "POST", { products });
    ev.target.reset(); await load(); say(products.length + " produits enregistrés.");
  } catch (e) { say(e.message); }
};

$("refresh").onclick = load;
$("logout").onclick = () => { token = ""; localStorage.removeItem("mcpsn_token"); $("newtoken").classList.add("hidden"); show(false); };
load();
