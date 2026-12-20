# Déploiement de Nka Wari sur Cloudflare Workers

## Portée de cette première étape

Cette configuration déploie le frontend React/Vite comme application monopage (SPA) sur Cloudflare Workers Static Assets.

- Build : `bun run build`
- Répertoire publié : `dist/`
- Prévisualisation locale Worker : `bun run preview:worker`
- Déploiement Worker : `bun run deploy` (équivaut à `npx wrangler deploy`)

Ne pas utiliser `npx wrangler preview` comme commande de déploiement. Cette commande de prévisualisation expérimentale est distincte de `wrangler deploy`.

## Configuration Cloudflare Workers Builds

Dans les paramètres de build du Worker :

- Build command : `bun run build`
- Deploy command : `bun run deploy` (ou `npx wrangler deploy`)
- Build output directory : `dist` si l'interface demande ce champ.

Le fichier `wrangler.jsonc` est la source de vérité pour le nom du Worker, le point d'entrée, les assets et le fallback SPA.

## Limitation backend explicite

Cette étape ne déploie pas encore le serveur Express de `server.ts`.

Le backend actuel dépend notamment de :
- Firebase Admin pour vérifier les jetons Firebase ;
- `pg` / `drizzle-orm/node-postgres` avec un pool PostgreSQL initialisé à partir de variables d'environnement ;
- l'accès au système de fichiers local pour les documents DOCX ;
- un démarrage Node classique avec `app.listen()`.

Ces dépendances ne deviennent pas compatibles avec Workers en ajoutant uniquement `nodejs_compat`. Une migration backend dédiée est nécessaire : authentification Supabase côté serveur, accès PostgreSQL via une liaison Cloudflare Hyperdrive (ou API Supabase adaptée), et stockage des documents via R2/Assets.

En attendant cette migration, le Worker renvoie volontairement une réponse JSON HTTP 503 explicite pour `/api/*`, au lieu de renvoyer silencieusement le HTML de la SPA. Les fonctionnalités qui appellent ces routes API ne sont donc pas encore disponibles sur ce déploiement frontend seul.

## Sécurité et périmètre

- Aucun secret, jeton, mot de passe ou identifiant de base de données n'est ajouté au dépôt.
- Aucun changement n'est appliqué au projet Supabase.
- Aucune migration de données ni suppression Firebase n'est effectuée.
- Aucun déploiement de production n'est lancé par cette modification.

## Étape suivante

Concevoir et tester séparément le backend Workers après validation des choix d'authentification et de connexion PostgreSQL. Ne pas activer de routes financières tant que l'authentification, l'isolation des espaces, les transactions atomiques et les tests de non-régression ne sont pas validés.
