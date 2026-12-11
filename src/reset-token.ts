// Usage : npm run reset-token -- <id-du-commerce>
// Génère un nouveau code secret pour un commerçant qui a perdu le sien. Il est affiché une seule fois.
import { Store } from "./store.js";

const shopId = process.argv[2];
if (!shopId) { console.error("Usage : npm run reset-token -- <id-du-commerce>"); process.exit(1); }
const store = new Store(process.env.DB_FILE ?? "data/mcp-sn.db");
try {
  console.log(`Nouveau code secret pour ${shopId} : ${store.rotateToken(shopId)}`);
} catch (e) {
  console.error((e as Error).message); process.exit(1);
}
