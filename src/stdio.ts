import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Store } from "./store.js";
import { notifierFromEnv, webhookNotifier, all } from "./notifier.js";
import { buildServer } from "./server.js";

const store = new Store(process.env.DB_FILE ?? "data/mcp-sn.db");
store.onOrderCreated = (e) => void all(notifierFromEnv(), webhookNotifier(store))(e);
if (process.env.SEED_DEMO === "1") store.seedFromFile("data/shops.json");
await buildServer(store).connect(new StdioServerTransport());
