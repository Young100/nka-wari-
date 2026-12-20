# Plan de migration du backend Nka Wari vers Cloudflare Workers

**Statut :** plan technique préparatoire ; aucune API financière n'est activée par ce document.  
**Base :** configuration frontend Workers de la PR #25.

## 1. Décision d'architecture

Conserver Express dans un premier temps, en l'exécutant sur Cloudflare Workers via l'adaptateur officiel `httpServerHandler` de `cloudflare:node` et le runtime `nodejs_compat`.

- React/Vite reste servi par Workers Static Assets.
- Express reste le routeur HTTP transitoire pour les API.
- Supabase Auth devient le fournisseur d'identité après bascule frontend coordonnée.
- Supabase PostgreSQL reste la base cible.
- Cloudflare Hyperdrive fournit la connexion PostgreSQL depuis le Worker.
- Cloudflare R2 est utilisé pour les documents et fichiers générés.
- Les appels Gemini restent côté serveur avec une clé stockée comme secret Worker.

Cette voie réutilise les routeurs Express existants, mais ne rend pas automatiquement toutes leurs dépendances compatibles avec Workers.

## 2. Blocages techniques identifiés dans le dépôt

### 2.1 Initialisation PostgreSQL

`src/db/index.ts` crée un `pg.Pool` global au chargement du module à partir de `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD` et `SQL_DB_NAME`.

Sur Workers, la connexion doit être construite à partir du binding `env.HYPERDRIVE.connectionString`. La documentation Cloudflare recommande un client `pg.Client` par requête, Hyperdrive gérant le pool de connexions en amont.

**Travail requis :** refactoriser l'accès DB en factory/context injecté par requête et faire propager le client Drizzle aux routeurs/services. Ne pas introduire un pool global Node classique ni utiliser un mot de passe PostgreSQL dans le code.

### 2.2 Identité et schéma de données incompatibles

Les routeurs Express actuels utilisent le schéma historique Drizzle avec les tables `users`, `personal_spaces`, `business_spaces`, `activities`, `financial_accounts` et `transactions`. Le projet Supabase actif possède un modèle différent : `user_profiles`, `workspaces`, `workspace_members`, `business_activities`, `financial_accounts`, `transactions`, `transaction_entries` et autres tables.

Le middleware Supabase Auth seul ne résout pas cette incompatibilité. Le UUID Supabase ne doit jamais être converti artificiellement en ID entier de l'ancien modèle.

**Travail requis :** adapter chaque domaine à la structure Supabase réellement déployée, en s'appuyant sur les migrations et politiques RLS actives. Ne pas rejouer l'ancien schéma Drizzle sur le projet hébergé.

### 2.3 Firebase Admin

`src/lib/firebase-admin.ts` utilise `node:fs`, `node:path` et Firebase Admin. Il ne doit pas être importé dans le graphe du Worker après la bascule Supabase Auth.

**Travail requis :** utiliser le middleware Supabase Auth qui valide le jeton auprès de l'endpoint Auth `/auth/v1/user` avec la clé publique/publishable. Ne jamais accepter un JWT simplement décodé localement et ne jamais utiliser `service_role` pour authentifier un utilisateur.

### 2.4 Fichiers DOCX

Le serveur actuel recherche les fichiers DOCX sur le système de fichiers local et utilise `res.download()`.

**Travail requis :** déplacer les documents générés vers R2 et retourner une réponse binaire avec les en-têtes de téléchargement appropriés. Ne pas compter sur un disque local persistant dans Workers.

### 2.5 Gemini

Le module Gemini lit `process.env.GEMINI_API_KEY` au niveau du module. Il faudra lire le secret à partir de l'environnement Worker, gérer son absence de façon explicite et préserver les limites de taille, les modèles autorisés et les contrôles de quota.

## 3. Séquence d'implémentation

### Phase A — Authentification Supabase côté navigateur et API

1. Ajouter un client Supabase navigateur unique avec `VITE_SUPABASE_URL` et une clé publishable/anon.
2. Remplacer le contexte Firebase par un contrat applicatif indépendant du fournisseur.
3. Brancher Google OAuth via `signInWithOAuth` et un `redirectTo` appartenant à la liste des Redirect URLs autorisées.
4. Vérifier le retour OAuth, la restauration de session, le rafraîchissement, la déconnexion et les erreurs.
5. Protéger les routes API par le middleware Supabase Auth ; rejeter les jetons Firebase après le cutover coordonné.
6. N'enlever Firebase du dépôt qu'après un scan des imports et des tests de non-régression.

**Google OAuth :** la configuration du fournisseur dans Supabase Dashboard ne bascule pas à elle seule l'application. Le frontend actuel utilise encore Firebase Auth. Le callback OAuth Google doit pointer vers l'URL de callback affichée dans les paramètres du fournisseur Supabase ; l'URL de retour de l'application doit être autorisée dans Auth > URL Configuration. Ne jamais mettre le Google Client Secret dans une variable `VITE_*`, dans Git ou dans le navigateur.

### Phase B — Connexion PostgreSQL compatible Workers

1. Créer une configuration Hyperdrive dédiée à l'environnement cible, reliée à Supabase PostgreSQL.
2. Ajouter uniquement l'identifiant Hyperdrive dans `wrangler.jsonc`; ne pas enregistrer de chaîne de connexion ni de mot de passe dans Git.
3. Activer le runtime Node.js requis par Express et `pg`.
4. Construire le client PostgreSQL/Drizzle à partir du binding Hyperdrive pour chaque requête et fermer proprement le client.
5. Tester connexion, rollback, transactions concurrentes, erreurs réseau, et propagation de `nkawari.auth_user_id` en portée transactionnelle locale.

Ne pas créer Hyperdrive automatiquement depuis la CI et ne pas placer de credentials de production dans les secrets GitHub.

### Phase C — Adaptation des domaines

Migrer les routeurs espaces et ledger vers les tables, RPC et politiques RLS du schéma Supabase actif. Chaque requête doit être liée à l'utilisateur vérifié et aux adhésions/permissions effectives.

Garde-fous obligatoires :
- pas de lecture ou mutation inter-espace ;
- pas de rôle ou workspace accepté depuis le navigateur sans vérification serveur ;
- transactions financières atomiques et idempotentes ;
- écritures validées immuables, corrections par compensation ;
- aucun cumul entre devises différentes ;
- transferts verrouillés dans un ordre déterministe ;
- aucune utilisation de `service_role` pour contourner les politiques utilisateur.

### Phase D — Documents et services externes

- Stockage DOCX et pièces jointes dans R2 avec clés non devinables et contrôles d'accès côté serveur.
- Gemini appelé depuis le Worker avec secrets d'environnement, limites de taille et gestion des quotas.
- Aucun secret ni contenu financier sensible dans les logs.

### Phase E — Validation et bascule

Automatiser les tests d'authentification, d'isolation entre utilisateurs, des rôles, des permissions, des transactions concurrentes, des compensations, des devises, des erreurs Hyperdrive et des téléchargements R2.

Le backend Worker ne sera activé qu'après :
- succès de la compilation et du bundle Worker ;
- tests d'intégration sur un environnement Supabase de staging ;
- vérification des politiques RLS et des RPC ;
- tests de non-régression de toutes les routes ;
- validation explicite du propriétaire avant bascule production.

## 4. Environnements et secrets

Séparer local, staging et production.

Variables publiques frontend :
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY` ou clé publishable

Bindings/secrets Worker :
- binding `HYPERDRIVE`
- binding R2 (ex. `DOCUMENTS_BUCKET`)
- secret `SUPABASE_URL` pour vérification Auth serveur
- secret `SUPABASE_ANON_KEY` ou publishable key pour vérification Auth
- secret `GEMINI_API_KEY`

Le secret Google OAuth est configuré dans Supabase Dashboard, pas dans le bundle frontend. La clé Supabase `service_role` n'est pas nécessaire au flux normal de vérification de jeton et ne doit pas être ajoutée au Worker tant qu'un besoin serveur précis, séparé et audité ne l'exige.

## 5. Hors périmètre

- Aucun déploiement de production.
- Aucune modification du projet Supabase hébergé, des migrations, des RPC ou des politiques RLS.
- Aucune suppression/désactivation Firebase.
- Aucune création de ressource Hyperdrive ou R2 distante sans validation de l'environnement et des paramètres.
- Aucune activation des routes financières tant que les phases précédentes ne sont pas validées.
