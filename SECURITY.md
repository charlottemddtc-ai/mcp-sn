# Sécurité

Ce que le serveur fait, et ce qu'il ne fait pas.

**Accès**
- Chaque commerçant a un code secret aléatoire, montré une fois, stocké en hash SHA-256. Un commerçant ne voit et ne traite que ses propres données.
- Code perdu : `npm run reset-token -- <id>`, lancé par celui qui gère le serveur.
- HTTPS (TLS 1.2 minimum) avec `TLS_CERT` et `TLS_KEY`. Sans certificat, le serveur refuse d'écouter hors du réseau local (sauf `ALLOW_INSECURE=1` derrière un proxy HTTPS).

**Commandes**
- Une commande faite par un agent est une demande. Aucun paiement n'est pris. Le commerçant l'accepte ou la refuse.

**IA (photos, vocaux, vidéos, textes)**
- Ce qu'une IA lit est un brouillon, validé par le commerçant avant enregistrement.
- La sortie de l'IA est filtrée : seules les lignes qui respectent le format (nom, prix entier, unité, stock entier) sont gardées. Une consigne cachée dans une photo ou un audio ne peut produire que des lignes de produits, jamais une action.
- Le fichier envoyé n'est pas gardé. Il part chez le fournisseur d'IA que tu as choisi : préviens tes commerçants.
- Limites : types de fichiers listés, 10 Mo par envoi, 30 envois par heure et par commerce.

**Appels sortants (flux de site, webhook)**
- https seulement, sans redirection, sans identifiants dans l'adresse, réponse limitée en taille et en durée.
- Les adresses internes (127.x, 10.x, 192.168.x, 169.254.x, etc.) sont refusées au moment de la connexion, y compris quand l'adresse est donnée en chiffres.
- Les accès protégés d'un flux (clé d'API du commerçant) sont chiffrés (AES-256-GCM) avec `CONNECTOR_KEY`. Sans cette clé, le serveur refuse de les garder.
- Les webhooks sont signés en HMAC-SHA256. Vérifie la signature de ton côté.

**Vidéos**
- ffmpeg tourne avec le format imposé selon le type annoncé, sans accès réseau, 60 secondes maximum, dans un dossier temporaire supprimé ensuite. Reste un programme qui lit des fichiers envoyés par des tiers : garde ffmpeg à jour, ou laisse `FFMPEG_PATH` vide pour refuser les vidéos.

**Général**
- Entrées validées (types, tailles, quantités). Limite de requêtes par adresse IP et d'inscriptions par heure.
- Aucun secret dans le code. Les clés viennent de variables d'environnement. La base (`data/*.db`) n'est pas versionnée.
- Le numéro de contact du commerçant n'est jamais renvoyé par les outils MCP.

Limite connue : le limiteur de débit est en mémoire (un seul serveur).

Pour signaler une faille : signalement privé sur le dépôt (Security > Report a vulnerability), sans publier les détails.
