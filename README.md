# mcp-sn

**Un serveur MCP open source qui rend les petits commerces commandables par des agents IA. Le commerçant n'a rien à ressaisir : le serveur lit son site, son CRM ou son ERP, son carnet en photo, ou son message vocal.**

[Démarrage](#démarrage) · [Ce que le serveur reçoit](#ce-que-le-serveur-reçoit) · [Réglages](#réglages) · [Ce qui manque](#ce-qui-manque)

---

## Pourquoi

Aux États-Unis, un agent IA peut commander sur des plateformes parce qu'elles ont un MCP. Au Sénégal, presque aucun commerce n'en a, donc l'agent ne peut rien faire. `mcp-sn` est ce MCP, pour eux.

Un agent se connecte à `/mcp` et peut :

- chercher un produit dans tous les commerces (`search_products`) et voir les commerces (`list_shops`) ;
- voir prix et stock (`check_availability`) ;
- envoyer une **demande** de commande (`create_order_request`) et suivre son statut (`get_order_status`).

Une commande n'est qu'une demande. Rien n'est payé. Le commerçant, ou son système, l'accepte ou la refuse. À l'acceptation, le stock baisse.

C'est un serveur, pas une application : le projet ne fournit aucun agent. Il y a une petite page web (`/`) pour essayer, mais tu peux t'en passer et appeler l'API depuis ton propre outil (bot WhatsApp, appli, ERP).

> **Projet en développement.** Version 0.3, testée en local avec des données de démo. Pas encore utilisée par un vrai commerce.

## Démarrage

Il faut Node 24 ou plus. ffmpeg seulement si tu veux accepter les vidéos.

```bash
git clone https://github.com/charlottemddtc-ai/mcp-sn.git
cd mcp-sn
npm install
npm test
npm run build
SEED_DEMO=1 npm start
```

Le serveur écoute sur `http://127.0.0.1:3000`. Le MCP est sur `/mcp`. `SEED_DEMO=1` charge deux commerces de démo si la base est vide.

Pour l'ouvrir sur internet, donne-lui un certificat : `TLS_CERT=... TLS_KEY=... HOST=0.0.0.0 npm start`. Sans certificat, il refuse d'écouter ailleurs qu'en local.

## Ce que le serveur reçoit

Le commerçant a un code secret (donné à l'inscription, `POST /api/shops`). Tous les appels ci-dessous l'envoient en `Authorization: Bearer <code>`.

| Source | Appel | Ce qui se passe |
|---|---|---|
| Photo de carnet | `POST /api/ingest/image` (jpeg, png, webp, gif) | une IA lit les produits |
| Message vocal | `POST /api/ingest/audio` (webm, ogg, mp3, m4a, wav) | transcription, puis lecture des produits |
| Vidéo | `POST /api/ingest/video` (mp4, mov, webm) | ffmpeg extrait le son (5 min max), puis comme le vocal |
| Texte | `POST /api/ingest/text` `{"text": "..."}` | lecture des produits |
| Site, CRM, ERP | `PUT /api/connector` `{"type": "json"\|"csv", "url": "...", "authHeader": "..."}` | le serveur relit le flux toutes les 30 min (`POST /api/connector/sync` pour forcer) |
| Import direct | `POST /api/products/bulk`, `POST /api/products/:id/stock` | le système du commerçant pousse ses produits ou son stock |

**Ce qui vient d'une IA est un brouillon.** Les photos, vocaux, vidéos et textes donnent un brouillon (`GET /api/drafts`). Rien n'est enregistré tant que le commerçant ne l'a pas validé (`POST /api/drafts/:id/confirm`, avec ses corrections si besoin). Un « 4500 » lu « 1500 », ça arrive.

**Les flux sont lus tels quels.** Un flux JSON ou CSV vient du système du commerçant : il est appliqué directement. Les noms de colonnes `name/nom/title`, `price/prix`, `unit/unité`, `stock/quantité` sont reconnus.

**Prévenir le site quand une commande arrive.** `PUT /api/webhook {"url": "https://..."}` : à chaque demande, le serveur envoie un POST JSON signé (`x-mcpsn-signature: sha256=<hmac>`, avec le secret rendu à la création). Le site répond avec l'API : `POST /api/orders/:id/decision` (`acceptee` ou `refusee`) et `POST /api/products/:id/stock` pour une rupture.

## Réglages

Les clés sont à toi, en variables d'environnement. Jamais dans le code.

| Variable | Rôle |
|---|---|
| `PORT`, `HOST` | adresse d'écoute (3000, 127.0.0.1) |
| `DB_FILE` | base SQLite (`data/mcp-sn.db`) |
| `TLS_CERT`, `TLS_KEY` | HTTPS |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | lecture des photos et des textes (Claude) |
| `TRANSCRIBE_URL`, `TRANSCRIBE_MODEL`, `TRANSCRIBE_KEY` | transcription, API compatible OpenAI (OpenAI, Groq, Whisper local) |
| `FFMPEG_PATH` | active les vidéos |
| `CONNECTOR_KEY` | 32 octets en base64 ; chiffre les accès aux flux protégés (`openssl rand -base64 32`) |
| `SYNC_MINUTES` | rythme de relecture des flux (30, `0` pour couper) |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID` | prévenir le commerçant par WhatsApp |
| `SEED_DEMO` | `1` pour charger les commerces de démo |

Sans clé, la source correspondante répond « désactivée » (HTTP 501). Le reste marche.

Code secret perdu : `npm run reset-token -- <id-du-commerce>`.

## Sécurité

Le détail est dans [SECURITY.md](SECURITY.md). Le plus important : codes secrets stockés en hash, sorties d'IA validées et jamais enregistrées sans accord, appels sortants (flux, webhook) bloqués vers les adresses internes, limites de taille et de débit.

## Ce qui manque

- Connecteurs dédiés WooCommerce, Shopify, Odoo, ERPNext. Aujourd'hui, ils passent par un flux JSON/CSV ou par l'API.
- Pour les vidéos, seul le son est lu, pas les images.
- Pas de paiement en ligne : chaque pays a ses moyens, à brancher chez toi.
- Une seule langue pour les messages (français).

## Contribuer

Les connecteurs sont le meilleur endroit pour commencer : voir `src/sync.ts`. Ouvre un ticket avant un gros changement.

## Licence

[MIT](LICENSE).
