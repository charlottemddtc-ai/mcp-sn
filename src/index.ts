import { readFileSync } from "node:fs";
import { Store } from "./store.js";
import { notifierFromEnv, webhookNotifier, all } from "./notifier.js";
import { providersFromEnv } from "./providers.js";
import { startSyncLoop } from "./sync.js";
import { createHttpServer } from "./http.js";

const store = new Store(process.env.DB_FILE ?? "data/mcp-sn.db");
store.onOrderCreated = (e) => void all(notifierFromEnv(), webhookNotifier(store))(e);
if (process.env.SEED_DEMO === "1") store.seedFromFile("data/shops.json");

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
const { TLS_CERT, TLS_KEY } = process.env;
if (!!TLS_CERT !== !!TLS_KEY) { console.error("TLS_CERT et TLS_KEY doivent être définis ensemble."); process.exit(1); }
const tls = TLS_CERT && TLS_KEY ? { cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) } : undefined;

const local = ["127.0.0.1", "::1", "localhost"].includes(host);
if (!local && !tls && process.env.ALLOW_INSECURE !== "1") {
  console.error(`Refus d'écouter sur ${host} sans HTTPS : les codes secrets passeraient en clair. Définis TLS_CERT et TLS_KEY (ou ALLOW_INSECURE=1 derrière un proxy HTTPS).`);
  process.exit(1);
}

const scheme = tls ? "https" : "http";
startSyncLoop(store, Number(process.env.SYNC_MINUTES ?? 30));
createHttpServer(store, { tls, providers: providersFromEnv(), ffmpeg: process.env.FFMPEG_PATH }).listen(port, host, () =>
  console.error(`mcp-sn : ${scheme}://${host}:${port}  (MCP sur /mcp, formulaire sur /)`));
