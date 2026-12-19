# Phase 0 — audit statique des sources de vérité Firebase / PostgreSQL / Supabase

Date : 19 décembre 2026  
Référence du dépôt audité : `62e71d4b9899cb181c6fd6791bb7903e5631175f`  
Statut : audit du code versionné uniquement. Aucun accès aux bases Firebase/Firestore ou PostgreSQL de production n'a été réalisé dans cette phase.

## 1. Conclusion exécutive

Le dépôt ne possède pas aujourd'hui une source de données unique pour les utilisateurs authentifiés. Il contient deux chemins de persistance distincts, sélectionnés au runtime :

1. **Firestore direct** si l'utilisateur est authentifié, que Firebase est configuré et que le client Firestore est disponible.
2. **API Express + PostgreSQL/Drizzle** si le client Firestore n'est pas disponible. Le jeton envoyé à cette API est toujours un jeton Firebase vérifié par Firebase Admin.

L'authentification frontend observée reste exclusivement Firebase Auth. Le fallback PostgreSQL ne constitue donc pas un cutover vers Supabase Auth : il utilise une identité Firebase et des tables PostgreSQL historiques avec IDs entiers.

Le projet Supabase live est une troisième cible distincte, basée sur Supabase Auth UUID + RLS et son schéma financier double entrée. Il n'est pas encore sélectionné par le code frontend audité. Aucun adaptateur Supabase JS/Auth n'a été démontré dans ce parcours.

**Conséquence :** la migration ne peut pas être traitée comme un simple transfert Firestore vers Supabase. Elle doit coordonner trois sujets séparés : l'identité, les données métier et le routage applicatif.

## 2. Preuves observées dans le code

| Fichier | Constat |
|---|---|
| `src/context/AuthContext.tsx` | Utilise `firebase/auth`, `onAuthStateChanged`, `signInWithPopup`, `signOut` et `getIdToken()`. Aucun client Supabase Auth dans ce contexte. |
| `src/lib/firebase.ts` | Initialise Firebase App, Auth et Firestore à partir de `firebase-applet-config.json` ou des variables `VITE_FIREBASE_*`. |
| `src/services/data-source.service.ts` | Choisit Firestore si `isFirebaseConfigured && db`; sinon construit les repositories HTTP Express. Le mode DEMO est séparé. |
| `src/services/api.service.ts` | Ajoute un Bearer token obtenu par `getAuthToken`, décrit comme jeton Firebase. |
| `src/middleware/auth.ts` | Valide le Bearer token avec `adminAuth.verifyIdToken()` depuis Firebase Admin. |
| `src/db/schema.ts` | Schéma PostgreSQL/Drizzle historique fondé sur `users.uid` texte et IDs `serial`/entiers. Il n'est pas le schéma Supabase live UUID. |
| `src/repositories/firestore/*` | Implémentations directes Firestore pour espaces, comptes, journal et opérations commerciales. |
| `src/server/modules/ledger/*`, `src/server/modules/spaces/*` | API métier Express utilisant les repositories Drizzle/PostgreSQL historiques. |

La sélection Firestore/API est une décision de configuration au runtime, pas une réplication automatique. Rien dans ce code ne prouve que les deux bases reçoivent les mêmes écritures ou qu'elles sont synchronisées.

## 3. Modèle Firestore statique : 19 entités

Le fichier `firebase-blueprint.json` décrit le profil et 18 sous-collections sous `/users/{userId}` :

| Entité / chemin | Destination Supabase live envisagée | État de couverture |
|---|---|---|
| `UserProfile` / `users/{uid}` | `user_profiles` + métadonnées Auth | Partielle : le profil live n'a pas de colonne email ; l'email doit rester dans Auth. |
| `PersonalSpace` | `workspaces` de type personnel | Partielle : modèle de workspace à mapper, un seul espace personnel par propriétaire. |
| `BusinessSpace` | `workspaces` de type professionnel | Partielle : vérifier/ajouter forme juridique, IFU, RCCM, pays et devise principale. |
| `Activity` | `business_activities` | Partielle : la colonne/code d'activité Firestore n'existe pas dans la table live actuelle ; fondation ACT en brouillon. |
| `FinancialAccount` | `financial_accounts` | Partielle : mapping des types et fournisseurs à effectuer ; solde calculé remplacé par écritures d'ouverture. |
| `TransactionEntry` | `transactions` + `transaction_entries` | Partielle : sémantique et cycle d'états différents ; conversion et rapprochement nécessaires. |
| `TransferRecord` | `interspace_transfers` ou journal de transfert interne | Partielle : distinguer transferts inter-espaces et transferts dans un même workspace. |
| `ReferenceCounter` | Compteurs privés + registre de références | Brouillon additif uniquement, non déployé sur le projet hébergé. |
| `BudgetItem` | Nouvelle table de budgets | Absente. |
| `SavingsGoal` | Nouvelle table d'objectifs d'épargne | Absente. |
| `SavingsContribution` | Table de contributions liée au ledger | Absente. Ne pas importer un montant courant sans rapprochement des écritures. |
| `ClientProspect` | Tables CRM clients/prospects | Absente. |
| `QuoteItem` | Tables devis et lignes de devis | Absente. |
| `InvoiceItem` | Tables factures, lignes et avoirs | Absente. |
| `BusinessPayment` | Tables paiements métier et allocations | Absente. |
| `ExpenseItem` | Dépenses métier ou journal comptable selon leur nature | Absente. |
| `SupplierProfile` | Tables fournisseurs | Absente. |
| `ReminderLogEntry` | Journal de relances | Absente. |
| `AppNotification` | Notifications et préférences/canaux | Absente. |

Le schéma Supabase live contrôlé comprend actuellement 11 tables : `user_profiles`, `workspaces`, `workspace_members`, `business_activities`, `activity_members`, `permission_audit_logs`, `financial_accounts`, `transactions`, `transaction_entries`, `interspace_transfers` et `financial_overdraft_settings`. Les vues de soldes sont dérivées du ledger.

Cette cartographie est structurelle. Elle ne donne ni le nombre réel de documents, ni les champs réellement présents dans chaque document historique.

## 4. Incompatibilités d'identité et de sécurité

- Firebase UID est une chaîne ; Supabase Auth utilise un UUID. Ne jamais convertir ou dériver un UUID à partir d'un email ou d'un UID sans stratégie d'identité explicite.
- Le schéma Drizzle historique possède `users.uid` texte, tandis que `user_profiles.id` est lié à l'UUID Supabase Auth.
- Le middleware Express vérifie les jetons Firebase. Après bascule, il faudra soit remplacer explicitement ce middleware par validation Supabase JWT, soit conserver un service de compatibilité temporaire strictement borné.
- Les règles Firestore observées sont centrées sur le propriétaire `/users/{uid}` et interdisent la suppression de plusieurs types de documents. Supabase introduit des membres et permissions workspace/activité. Les règles ne sont pas équivalentes.
- Les deux comptes Supabase Auth présents lors du dernier audit ont été confirmés comme comptes de test ; ils ne sont pas des correspondances de comptes clients et sont exclus de tout backfill.
- Ne pas faire de rapprochement automatique par email seul. Préparer une table de correspondance contrôlée entre Firebase UID, Supabase Auth UUID et statut de migration.

## 5. Plan de collecte en lecture seule — données réelles

L'audit statique ne peut pas établir quelle base est réellement utilisée par chaque déploiement. Pour compléter cette phase, un inventaire read-only séparé est nécessaire sur chaque environnement identifié :

### Firebase / Firestore
- Projet Firebase et database ID réellement utilisés par développement, staging et production.
- Nombre de documents par collection et sous-collection.
- Nombre d'utilisateurs Auth, fournisseurs de connexion et états de compte.
- Répartition des champs optionnels, valeurs nulles, valeurs hors schéma et documents orphelins.
- Exports agrégés ou rapports de contrôle, sans copier de données personnelles dans GitHub.
- Inventaire Storage des objets et métadonnées ; le dépôt ne suffit pas à confirmer le contenu réel de Cloudflare R2 ou d'un autre stockage.

### PostgreSQL/Drizzle historique
- Instance réellement utilisée par le backend déployé.
- Comptages par table, plages temporelles, doublons, relations orphelines.
- Comparaison des UID Firebase et des espaces/comptes/journaux.
- Vérification si PostgreSQL est une base active, un fallback, une ancienne cible ou une base de test.

### Supabase
- Reconfirmer l'état des 11 tables, comptes Auth et objets de stockage en lecture seule.
- Maintenir les comptes de test exclus de tout import.
- Les drafts SQL et les tests CI éphémères ne sont pas un déploiement distant.

**Prérequis d'accès :** autorisation explicite en lecture seule aux projets concernés. Aucun secret ne doit être transmis dans une conversation ou ajouté au dépôt. Si l'accès direct n'est pas disponible, utiliser des exports anonymisés ou des rapports agrégés produits localement par le propriétaire.

## 6. Ordre recommandé avant tout cutover

1. Identifier les projets et environnements actifs, sans supposer que le fichier de configuration local correspond à la production.
2. Produire les comptages et profils de données Firestore et PostgreSQL, séparément.
3. Construire une table de mapping des identités et IDs, avec gestion des collisions et comptes désactivés.
4. Définir le mapping de chaque document vers le schéma Supabase live et concevoir les domaines absents par migrations additives.
5. Définir les règles de rapprochement du ledger : soldes historiques, opérations d'ouverture, doublons, transferts, frais, compensations et devises.
6. Exécuter un dry-run de migration sur une copie isolée, avec totaux de contrôle et rapports de rejets.
7. Tester une période de double lecture ou de bascule par cohorte, avec idempotence, observabilité et plan de rollback.
8. Désactiver Firebase seulement après validation métier, rapprochement comptable, tests d'accès et sauvegarde vérifiée.

## 7. Garde-fous

- Aucune migration distante, aucun backfill, aucune écriture sur Firebase, PostgreSQL ou Supabase sans autorisation spécifique.
- Ne pas fusionner PR #21 ou #22 comme substitut à une migration de données.
- Ne pas supprimer Firebase SDK, Firebase Auth, Firestore Rules ou collections avant la fin d'une période de rollback validée.
- Ne jamais importer `computedBalance` comme solde mutable : convertir en écritures d'ouverture puis rapprocher les soldes.
- Ne jamais additionner des montants de devises différentes.
- Préserver les IDs sources et références historiques dans les métadonnées de migration/audit.
- Les fichiers, justificatifs et pièces jointes nécessitent un inventaire de stockage séparé et des checksums.

## 8. Limites et prochaines décisions

Cet audit ne confirme pas le contenu réel des bases, la source de vérité de production, ni le nombre d'utilisateurs. Il ne valide pas non plus la couverture des domaines métier absents.

La prochaine tâche autorisée techniquement est un inventaire agrégé en lecture seule des environnements source, puis un rapport de rapprochement. Le cutover d'identité et le cutover des données doivent rester deux chantiers coordonnés mais distincts.

## Confirmation utilisateur — environnement Firebase de test

Le propriétaire du projet a confirmé le 19 décembre 2026 que les données présentes dans Firestore étaient uniquement des données de test et qu'aucune donnée importante n'y était conservée. Il a également confirmé que les comptes Firebase Authentication étaient exclusivement des comptes de test.

Conséquences pour la stratégie de transition :
- aucune migration des documents Firestore ni reprise des comptes Firebase Auth n'est prévue ;
- aucun mécanisme de synchronisation historique Firestore → Supabase n'est requis ;
- les anciens UID Firebase ne doivent pas être convertis ou rapprochés automatiquement des UUID Supabase ;
- Supabase Auth devient la cible d'identité pour les nouveaux utilisateurs ;
- les dépendances Firebase dans le frontend et l'API seront retirées après validation du parcours Supabase de bout en bout ;
- les comptes Supabase de test existants restent exclus de toute reprise automatique.

Cette confirmation est une déclaration du propriétaire du projet ; elle ne constitue pas une inspection indépendante des données Firebase. Aucune suppression de projet, de données ou de configuration Firebase n'a été effectuée.
