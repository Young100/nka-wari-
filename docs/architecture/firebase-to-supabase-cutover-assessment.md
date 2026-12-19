# Nka Wari — Audit de transition Firebase vers Supabase

> **Statut : audit d'architecture et plan de transition uniquement.**
> **Mise à jour du 19 décembre 2026 :** les sections historiques qui décrivent le DDL Supabase v3 sont conservées comme trace de l'audit initial. Le modèle de référence actuel est le schéma Supabase live réconcilié à partir des 31 migrations exactes ; voir l'addendum de la section 10.
> Ce document ne déclenche aucune migration, aucun import de données, aucun changement d'authentification et aucune opération sur un service distant.

## 1. Conclusion exécutive

La transition Firebase → Supabase n'est pas un simple remplacement du SDK d'authentification. Le dépôt contient actuellement deux chemins de persistance authentifiés et deux modèles d'identité distincts :

1. **Firebase Auth + Firestore** : chemin sélectionné par le frontend lorsque la configuration Firebase et Firestore sont disponibles.
2. **Firebase Auth + API Express + PostgreSQL/Drizzle** : chemin de repli lorsque le chemin Firestore n'est pas disponible.

Le nouveau socle Supabase proposé dans `docs/architecture/supabase-core-ddl-v3-draft.sql` utilise encore un troisième modèle : `auth.users.id UUID`, `auth.uid()`, RLS Supabase et RPC financières privilégiées.

Ces modèles ne sont pas interchangeables. Une bascule directe de Firebase Auth vers Supabase Auth sans migration des données, des identifiants et des autorisations risquerait de rendre les données existantes inaccessibles ou de créer deux sources de vérité.

## 2. État constaté dans le code

### 2.1 Authentification frontend

- `src/context/AuthContext.tsx` utilise Firebase Auth, `onAuthStateChanged`, `signInWithPopup` et `signOut`.
- La connexion Google est actuellement implémentée avec `GoogleAuthProvider`.
- `getIdToken()` renvoie un jeton Firebase.
- `src/lib/firebase.ts` initialise Firebase Auth et Firestore à partir de `firebase-applet-config.json` ou des variables `VITE_FIREBASE_*`.

### 2.2 Sélection des sources de données

- `src/services/data-source.service.ts` sélectionne les dépôts Firestore lorsque l'utilisateur est authentifié, que Firebase est configuré et que Firestore est initialisé.
- Dans ce cas, les espaces, comptes, écritures et opérations passent par les dépôts `src/repositories/firestore/*`.
- Sinon, le frontend utilise les dépôts HTTP `Authenticated*Repository`, qui appellent l'API Express avec le jeton Firebase.
- Le mode DEMO est un troisième mode, séparé des deux chemins authentifiés.

**Conséquence :** selon la configuration du build, deux utilisateurs authentifiés peuvent ne pas utiliser le même backend de persistance. La migration doit d'abord désigner une source de vérité unique.

### 2.3 Authentification backend et modèle PostgreSQL existant

- `src/middleware/auth.ts` vérifie les jetons avec Firebase Admin (`verifyIdToken`).
- `src/db/users.ts` synchronise le Firebase UID dans la table Drizzle `users`.
- `src/db/schema.ts` définit actuellement des identifiants internes numériques (`serial` / `integer`) et conserve le Firebase UID dans `users.uid`.
- `src/db/index.ts` transmet l'identité interne via le paramètre transactionnel `nkawari.auth_user_id`.
- Les scripts `src/db/sql/a2_2b_1/*` décrivent une architecture PostgreSQL existante fondée sur les rôles `ai_studio_admin` / `ai_studio_app_user`, les identifiants entiers et le GUC applicatif `nkawari.auth_user_id`.

### 2.4 Nouveau modèle Supabase proposé

- Les brouillons `docs/architecture/supabase-core-ddl-v3-draft.sql`, `supabase-auth-provisioning-v1-draft.sql` et `supabase-financial-rpcs-v1-draft.sql` utilisent `auth.users`, des UUID, `auth.uid()`, des politiques RLS et des RPC financières.
- Ce modèle n'est pas une migration additive automatique du schéma Drizzle actuel.
- Les tests PostgreSQL 18 CI utilisent un shim minimal de Supabase Auth. Ils valident les scripts et les invariants SQL dans un conteneur jetable, mais ne valident pas encore GoTrue, les JWT Supabase réels ni PostgREST.

## 3. Incompatibilités à résoudre avant le cutover

| Sujet | Architecture actuelle | Cible Supabase |
|---|---|---|
| Identité externe | Firebase UID (string) | `auth.users.id` (UUID) |
| Identité relationnelle | `users.id` entier + `users.uid` | UUID Supabase |
| Jeton frontend | Firebase ID token | Supabase access token |
| Vérification serveur | Firebase Admin `verifyIdToken` | Validation JWT Supabase / contexte Auth Supabase |
| Isolation SQL | GUC `nkawari.auth_user_id` + politiques historiques | `auth.uid()` + RLS Supabase |
| Persistance authentifiée | Firestore ou API PostgreSQL selon configuration | PostgreSQL Supabase comme source de vérité |
| Mutations financières | Dépôts Firestore et/ou API Express/Drizzle | RPC financières atomiques + RLS |

## 4. Risques de migration

1. **Perte de correspondance d'identité** : un Firebase UID n'est pas l'UUID Supabase d'un utilisateur. Ne jamais convertir ou dériver un UUID à partir du Firebase UID.
2. **Comptes existants** : la reprise des utilisateurs doit définir une stratégie Google OAuth, de réauthentification ou d'import compatible. Ne pas supposer que les mots de passe Firebase peuvent être réutilisés tels quels.
3. **Données Firestore** : les documents Firestore doivent être inventoriés, exportés, normalisés et rapprochés du modèle relationnel. Ne pas présumer que PostgreSQL contient toutes les données actuelles.
4. **Double source de vérité** : conserver en parallèle des écritures Firestore et PostgreSQL après cutover créerait des divergences financières.
5. **Autorisations** : les règles Firestore, le middleware Express, les anciennes politiques PostgreSQL et les politiques RLS Supabase n'ont pas les mêmes sémantiques.
6. **Rétrocompatibilité API** : les dépôts frontend et les DTO utilisent encore les identifiants et contrats historiques ; le cutover doit être coordonné entre client, API, schéma et tests.

## 5. Architecture cible recommandée

- **Supabase Auth** devient l'unique fournisseur d'identité.
- **Supabase PostgreSQL** devient l'unique source de vérité des données métier et financières.
- **RLS** applique l'isolation utilisateur et les permissions d'espace à partir de `auth.uid()`.
- **RPC financières** effectuent les mutations du journal, transferts et compensations de façon atomique et idempotente.
- **Express** peut rester pour les fonctionnalités serveur qui le justifient (IA, webhooks, génération de documents et intégrations). Toute route privée doit valider le jeton Supabase et ne jamais faire confiance à un identifiant fourni par le client.
- Si Express se connecte à PostgreSQL avec un rôle privilégié ou une clé service, il doit rétablir explicitement le contexte d'identité et les contrôles d'autorisation ; ne pas supposer que la RLS s'applique automatiquement à un rôle qui la contourne.
- **Firestore** doit être retiré du chemin d'écriture après migration et rapprochement des données. Son éventuelle conservation temporaire doit être strictement en lecture seule et limitée dans le temps.

## 6. Plan de transition par lots

### Lot A — Inventaire et gel de la source de vérité (lecture seule)
- Identifier le mode réellement déployé et les variables/configurations actives sans exposer de secrets.
- Déterminer si les données de production sont principalement dans Firestore, PostgreSQL ou réparties entre les deux.
- Inventorier les collections Firestore, tables PostgreSQL, comptes, espaces, activités, écritures, transferts, pièces jointes et références.
- Établir un rapport de correspondance des identifiants Firebase UID, `users.id` et UUID cible.
- **Sortie attendue :** matrice de données et décision documentée sur la source de vérité.

### Lot B — Stratégie d'identité
- Choisir le flux Google OAuth Supabase et le comportement pour les utilisateurs existants.
- Définir la table ou le mécanisme sécurisé de correspondance des identités historiques.
- Définir les procédures de réauthentification, de récupération de compte et de gestion des comptes dupliqués.
- **Sortie attendue :** spécification d'identité et tests de migration sans données réelles.

### Lot C — Adaptateur Auth côté frontend et backend
- Introduire un fournisseur d'authentification Supabase derrière une interface stable.
- Remplacer la dépendance directe à Firebase dans `AuthContext` et le fournisseur de jeton API.
- Remplacer Firebase Admin dans `requireAuth` par une validation Supabase appropriée.
- Préserver les états loading, session expirée, déconnexion et erreurs OAuth.
- **Sortie attendue :** tests unitaires et d'intégration du cycle de session.

### Lot D — Migration des données
- Construire un export reproductible et chiffré des données sources autorisées.
- Transformer les identifiants et relations vers les UUID et contraintes cibles.
- Préserver les montants, devises, dates, références et historiques ; ne jamais recalculer ou agréger des soldes multi-devises.
- Comparer les nombres de lignes, sommes par compte/devise, relations et empreintes avant/après.
- **Sortie attendue :** rapport de rapprochement sur environnement isolé.

### Lot E — Bascule contrôlée
- Tester l'ensemble sur un projet Supabase de staging distinct.
- Prévoir sauvegarde, fenêtre de gel des écritures, procédure de retour arrière et surveillance.
- Basculer une seule source de vérité ; désactiver les écritures Firebase/Firestore après cutover.
- **Sortie attendue :** validation explicite avant toute opération sur production.

## 7. Garde-fous non négociables

- Aucune lecture ou écriture sur les données de production sans autorisation explicite.
- Aucun secret Firebase, Supabase ou Google Cloud ne doit être copié dans le dépôt ou dans la conversation.
- Aucune migration destructive, suppression de compte ou fusion d'identités automatique.
- Aucun double-write financier entre Firestore et PostgreSQL.
- Aucun basculement avant rapprochement des données et tests de récupération.
- Les brouillons SQL Supabase restent non exécutables hors conteneur CI tant qu'ils n'ont pas été approuvés et transformés en migrations versionnées.
- Ne pas fusionner cette étude avec la PR de durcissement SQL ; les périmètres doivent rester séparés.

## 8. Résultat de l'inventaire des données

Un inventaire détaillé est disponible dans `docs/architecture/firebase-supabase-data-inventory.md`.

Il identifie 19 types de documents Firestore (profil + 18 sous-collections), contre 8 tables PostgreSQL/Drizzle historiques et 11 tables dans le DDL Supabase v3. Le modèle Supabase actuel ne couvre pas encore les budgets, l'épargne, le CRM, les devis, factures, paiements, dépenses, fournisseurs, relances et notifications.

Des incompatibilités bloquantes ont également été relevées :
- les types Orange Money, Moov Money, Telecel Money et Wave ne sont pas représentés distinctement dans le CHECK `account_kind` cible ;
- les compteurs de références Firestore/PostgreSQL n'ont pas d'équivalent dans le DDL Supabase v3 ;
- le statut `DRAFT` des écritures Firestore n'a pas de représentation dans la table cible `transactions` ;
- les soldes de compte Firestore doivent être rapprochés des écritures `OPENING_BALANCE` sans double comptage ;
- les règles Firestore propriétaire seul diffèrent des permissions collaborateur du modèle cible.

Ces écarts doivent être traités avant une migration complète. Le détail des correspondances et des décisions à prendre figure dans le document d'inventaire.

## 9. Décision immédiate

**Ne pas remplacer Firebase dans le code à ce stade.** La première étape est de déterminer quelle base contient réellement les données authentifiées actuellement utilisées et de produire une cartographie complète des données à migrer. Le cutover d'identité et le cutover des données doivent être coordonnés, mais testés séparément.


## 10. Addendum — modèle Supabase live réconcilié (19 décembre 2026)

Les descriptions du « DDL Supabase v3 » dans les sections 1, 3 et 8 retracent une première proposition et **ne décrivent pas le schéma actuellement déployé**. La cible de travail est désormais le modèle live reconstitué à partir des 31 migrations versionnées et rejoué en CI sur une stack Supabase locale.

Le schéma live de référence comprend 11 tables : `user_profiles`, `workspaces`, `workspace_members`, `business_activities`, `activity_members`, `permission_audit_logs`, `financial_accounts`, `transactions`, `transaction_entries`, `interspace_transfers` et `financial_overdraft_settings`, ainsi que les vues `account_balances` et `account_available_balances`. Il utilise un journal double entrée, des transactions à états, des transferts inter-espaces avec réservations, des permissions workspace/activité et des soldes dérivés des écritures.

Les fondations Auth, privilèges des vues, références NW/TRF/ACT et durcissement des RPC sont encore des **brouillons additifs** : leur validation CI locale ne signifie pas qu'ils ont été déployés sur le projet hébergé. Les 11 tables applicatives live étaient vides lors du dernier audit ; les deux comptes Auth présents ont été identifiés par le propriétaire comme comptes de test et sont exclus de tout plan de reprise client.

Les écarts métier restent : budgets, objectifs et contributions d'épargne, CRM, devis, factures/avoirs, paiements, dépenses, fournisseurs, relances et notifications. Le modèle live représente déjà les comptes Mobile Money via `account_type='mobile_money'` et `provider_code` contraint à `orange_money`, `moov_money`, `telecel_money` ou `wave`. Les statuts de transaction live comprennent `draft`, `pending`, `validated` et `cancelled`. Les références documentaires sont en cours de préparation dans un brouillon distinct.

La CI du HEAD `62e71d4b9899cb181c6fd6791bb7903e5631175f` a réussi sur les deux workflows : rejeu complet des 31 migrations avec Auth/JWT/PostgREST et tests métier/concurrence via HTTP ; validation PostgreSQL 18. Cela confirme la reproductibilité de l'environnement éphémère et les scénarios testés, pas la migration de données ni la bascule applicative.

**Décision inchangée :** ne pas remplacer Firebase et ne pas écrire sur le projet Supabase hébergé tant que l'inventaire des données réelles, le mapping des identités, la couverture des domaines et le plan de retour arrière ne sont pas validés.
