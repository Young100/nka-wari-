# Nka Wari — Inventaire des données Firebase, PostgreSQL et cible Supabase

> **Statut : analyse statique du dépôt uniquement.**
> Aucun accès aux projets Firebase, Cloud SQL ou Supabase n'a été effectué. Aucun export réel, aucune lecture de données utilisateur, aucune migration et aucune écriture distante.

## 1. Résultat exécutif

L'inventaire du code et des schémas met en évidence trois périmètres de données distincts :

- **Firestore** décrit 19 types de documents (le document profil `users/{uid}` et 18 sous-collections).
- **PostgreSQL/Drizzle historique** déclare 8 tables métier : `users`, `personal_spaces`, `business_spaces`, `activities`, `financial_accounts`, `document_counters`, `transfers`, `transactions`.
- **Le DDL Supabase cible v3** déclare 11 tables : `profiles`, `personal_spaces`, `business_spaces`, `activities`, `workspace_members`, `permission_catalog`, `workspace_member_permissions`, `financial_accounts`, `transfers`, `transactions`, `financial_idempotency_keys`.

**Conclusion : le DDL Supabase v3 ne couvre pas encore l'ensemble du modèle métier Firestore.** Il couvre le noyau espaces/collaboration/comptes/journal, mais pas les budgets, l'épargne, le CRM, les devis, les factures, les paiements, les dépenses, les fournisseurs, les relances ni les notifications. Il ne contient pas non plus de table de compteurs documentaires équivalente à Firestore `referenceCounters` / PostgreSQL `document_counters`.

Ce constat bloque une migration complète de toutes les données et une bascule générale vers Supabase. Il n'empêche pas de poursuivre une migration par domaines, à condition de définir clairement les fonctionnalités couvertes et celles qui restent sur l'ancien système.

## 2. Inventaire Firestore

Le blueprint `firebase-blueprint.json` définit le profil `/users/{userId}` et les 18 sous-collections suivantes, toutes dans le périmètre de l'utilisateur :

| Chemin Firestore | Entité | Rôle |
|---|---|---|
| `users/{uid}` | UserProfile | Profil et devise par défaut |
| `users/{uid}/personalSpaces` | PersonalSpace | Espace personnel |
| `users/{uid}/businessSpaces` | BusinessSpace | Espaces professionnels |
| `users/{uid}/activities` | Activity | Activités des espaces professionnels |
| `users/{uid}/accounts` | FinancialAccount | Comptes et informations de solde |
| `users/{uid}/transactions` | TransactionEntry | Journal des écritures |
| `users/{uid}/transfers` | TransferRecord | Transferts |
| `users/{uid}/referenceCounters` | ReferenceCounter | Séquences NW/TRF/ACT/DEV/FAC/AVO/PAY |
| `users/{uid}/budgets` | BudgetItem | Budgets |
| `users/{uid}/savingsGoals` | SavingsGoal | Objectifs d'épargne |
| `users/{uid}/savingsContributions` | SavingsContribution | Versements d'épargne |
| `users/{uid}/clients` | ClientProspect | Clients et prospects |
| `users/{uid}/quotes` | QuoteItem | Devis |
| `users/{uid}/invoices` | InvoiceItem | Factures et avoirs |
| `users/{uid}/payments` | BusinessPayment | Encaissements |
| `users/{uid}/expenses` | ExpenseItem | Dépenses professionnelles |
| `users/{uid}/suppliers` | SupplierProfile | Fournisseurs |
| `users/{uid}/reminderLogs` | ReminderLogEntry | Historique des relances |
| `users/{uid}/notifications` | AppNotification | Notifications |

Le dépôt contient aussi `firestore.rules`, qui applique une règle de refus par défaut et isole les documents sous le UID Firebase. Les règles exigent un utilisateur connecté avec adresse e-mail vérifiée. Les transactions et transferts ne peuvent pas être modifiés ni supprimés via les règles client ; les suppressions sont refusées pour toutes les collections listées. Le modèle Firestore actuel est centré sur le propriétaire UID : il ne représente pas le modèle collaboratif granulaire du futur DDL Supabase.

## 3. Couverture réelle du chemin API de repli

Le sélecteur `src/services/data-source.service.ts` choisit les dépôts Firestore si Firebase est configuré et que Firestore est disponible. Sinon, il instancie les dépôts HTTP authentifiés pour les espaces, comptes et journal.

Le contrat `WorkspaceRepositories.operations` est optionnel. Le chemin Firestore lui fournit `FirestoreOperationsRepository`, mais le chemin API de repli ne fournit aucun dépôt `operations`.

Le serveur `server.ts` expose actuellement les routeurs `/api/spaces`, `/api/ledger` et `/api/ai`. Aucun routeur API dédié aux budgets, objectifs d'épargne, CRM, devis, factures, paiements, dépenses, fournisseurs, relances ou notifications n'a été trouvé dans l'arborescence examinée.

**Conséquence :** les domaines opérationnels décrits dans Firestore ne disposent pas d'une parité de persistance via le fallback HTTP actuel. La cible Supabase doit fournir ces domaines avant que Firestore puisse être désactivé sans perte fonctionnelle. Ce constat ne prouve pas quels modules sont actuellement visibles dans chaque build, mais il montre que le chemin de repli n'expose pas aujourd'hui le même contrat de données que le chemin Firestore.

## 4. Inventaire PostgreSQL historique (Drizzle)

Le fichier `src/db/schema.ts` déclare les huit tables suivantes :

| Table | Fonction | Identifiants |
|---|---|---|
| `users` | Profil synchronisé depuis Firebase Auth | `id` entier auto-incrémenté et `uid` Firebase unique |
| `personal_spaces` | Espace personnel | ID entier, FK vers `users.id` |
| `business_spaces` | Espaces professionnels | ID entier, FK vers `users.id` |
| `activities` | Activités | ID entier, FK vers `business_spaces.id` |
| `financial_accounts` | Comptes | ID entier, FK utilisateur et espace |
| `document_counters` | Numérotation des documents | ID entier, portée utilisateur/espace/préfixe/année |
| `transfers` | Transferts | ID entier et relations aux comptes/écritures |
| `transactions` | Écritures financières | ID entier et relations au compte/espace |

Le middleware `src/middleware/auth.ts` valide actuellement les jetons Firebase avec Firebase Admin. `src/db/users.ts` synchronise le Firebase UID vers `users.uid`. `src/db/index.ts` utilise `nkawari.auth_user_id` comme contexte transactionnel applicatif pour les opérations PostgreSQL.

Les dépôts Firestore couvrent des domaines supplémentaires qui ne figurent pas dans le schéma Drizzle actuel. Une migration basée uniquement sur les tables PostgreSQL historiques manquerait donc des données métier actuellement décrites par le blueprint Firestore.

## 5. Matrice de couverture vers Supabase v3

| Domaine source | Cible Supabase actuelle | État | Travail requis |
|---|---|---|---|
| UserProfile | `profiles` | Partiel | Faire correspondre Firebase UID et UUID Auth sans dérivation ; définir la reprise des comptes |
| PersonalSpace | `personal_spaces` | Couvert structurellement | Mapping des IDs et timestamps |
| BusinessSpace | `business_spaces` | Couvert structurellement | Mapping des IDs et vérifier `country_code` / contraintes |
| Activity | `activities` | Couvert structurellement | Mapping des IDs et contrôle de l'appartenance |
| FinancialAccount | `financial_accounts` | Partiel | Mapping des types de comptes et migration du solde initial en écriture |
| TransactionEntry | `transactions` | Partiel | Mapping des IDs/références et stratégie explicite pour `DRAFT` / `VALIDATED` |
| TransferRecord | `transfers` + 2 transactions | Partiel | Reconstituer et vérifier les deux jambes et leurs références |
| ReferenceCounter | Aucune table cible | Absent | Concevoir une allocation atomique des références dans PostgreSQL/RPC |
| BudgetItem | Aucune table cible | Absent | Concevoir table, contraintes, RLS et API |
| SavingsGoal | Aucune table cible | Absent | Concevoir table et relation éventuelle à un compte |
| SavingsContribution | Aucune table cible | Absent | Concevoir historique des versements et relation à l'objectif |
| ClientProspect | Aucune table cible | Absent | Concevoir CRM, espace/activité et permissions |
| QuoteItem | Aucune table cible | Absent | Concevoir devis, lignes, statuts et références |
| InvoiceItem | Aucune table cible | Absent | Concevoir factures/avoirs immuables, statuts et liens |
| BusinessPayment | Aucune table cible | Absent | Concevoir paiements, frais, facture et compte de destination |
| ExpenseItem | Aucune table cible | Absent | Concevoir dépenses, statuts et liens comptables |
| SupplierProfile | Aucune table cible | Absent | Concevoir fournisseurs et échéanciers |
| ReminderLogEntry | Aucune table cible | Absent | Concevoir journal des relances |
| AppNotification | Aucune table cible | Absent | Concevoir notifications et état de lecture |

Les tables `workspace_members`, `permission_catalog` et `workspace_member_permissions` sont des capacités nouvelles du modèle cible ; elles ne correspondent pas à une collection Firestore existante dans l'inventaire actuel. `financial_idempotency_keys` est un mécanisme technique cible, pas une collection métier à importer telle quelle.

## 6. Incompatibilités fonctionnelles précises à résoudre

### 6.1 Types de comptes Mobile Money

Le blueprint Firestore accepte notamment `ORANGE_MONEY`, `MOOV_MONEY`, `TELECEL_MONEY`, `WAVE`, `BANK` et `SAVINGS`. Le DDL Supabase v3 limite actuellement `financial_accounts.account_kind` à `CASH`, `BANK`, `MOBILE_MONEY_MANUAL` et `SAVINGS`.

Il faut définir un mapping sans perte : soit conserver les opérateurs comme valeurs distinctes dans le modèle cible, soit utiliser un couple type/provider avec une règle de conversion explicite. Ne pas fusionner silencieusement les opérateurs Mobile Money. Le champ `country_code` cible est `char(2)`, alors que le blueprint accepte 2 à 3 caractères ; les valeurs historiques de 3 caractères doivent être identifiées avant import.

### 6.2 Soldes et écritures d'ouverture

Dans Firestore, un compte conserve `openingBalance` et `computedBalance`. Le dépôt `firestore-accounts.repository.ts` crée aussi, dans la même transaction Firestore, une écriture `OPENING_BALANCE` validée lorsque le solde initial est supérieur à zéro.

Dans le modèle cible, le solde doit être reconstruit à partir du journal ; `financial_accounts` ne stocke pas `openingBalance` ou `computedBalance`. La migration doit donc éviter le double comptage : importer l'écriture d'ouverture existante comme écriture source de vérité, puis recalculer le solde de contrôle à partir du journal. Ne pas importer le solde calculé comme une seconde écriture.

### 6.3 Champs financiers et métadonnées non couverts

Outre les statuts, le schéma Firestore contient des attributs dont l'équivalent n'apparaît pas dans le DDL cible :
- `transactions.origin`, `reconciled`, `attachmentName` et `accountName` ;
- `financial_accounts.openingBalance` et `computedBalance` (les soldes cibles sont dérivés du journal) ;
- le canal `CARD` autorisé dans le blueprint Firestore, mais absent du CHECK `transactions.channel` cible, qui accepte notamment `OTHER`.

Chaque champ doit être classé comme donnée à migrer, donnée dérivable ou donnée à archiver. Les pièces jointes nécessitent en plus l'inventaire du stockage réel (Firestore ne contient ici que le nom de pièce jointe dans le document). Ne pas supprimer ces attributs au moment du mapping sans décision explicite.

### 6.4 Statuts des écritures

Le blueprint Firestore distingue `DRAFT` et `VALIDATED`. Le DDL Supabase v3 ne comporte actuellement pas de colonne `status` sur `transactions` et ses RPC créent des écritures financières immuables.

Avant migration, il faut décider si les brouillons doivent être conservés dans une table de préparation distincte, ajoutés au modèle avec des règles de transition explicites, ou exclus du grand livre validé après archivage/export. Ne jamais convertir automatiquement un brouillon en écriture validée.

### 6.5 Références et compteurs

Firestore conserve des compteurs atomiques par espace, préfixe et année pour `NW`, `TRF`, `ACT`, `DEV`, `FAC`, `AVO` et `PAY`. Le PostgreSQL historique possède `document_counters`. Le DDL Supabase v3 et les RPC financières actuelles ne définissent pas encore de table ou fonction d'allocation équivalente.

Le générateur de référence doit être conçu côté serveur et transactionnel avant tout cutover. Les références déjà émises doivent être conservées exactement ; ne pas les régénérer à partir d'un ordre de migration.

### 6.6 Montants et précision XOF

Firestore stocke les montants en nombre ; le schéma PostgreSQL historique utilise `numeric(18,2)), tandis que le DDL Supabase impose des montants XOF entiers. La migration doit détecter et rapporter toute valeur XOF fractionnaire. Aucun arrondi automatique ne doit être effectué : toute anomalie doit être résolue selon une règle comptable approuvée et traçable.

### 6.7 Collaborateurs et autorisations

Les règles Firestore sont fondées sur le UID propriétaire et l'e-mail vérifié. Le modèle Supabase permet des collaborateurs, rôles et permissions `ALLOW/DENY`. Il ne faut pas inventer des membres historiques : les données Firestore actuelles ne fournissent pas de correspondance complète pour ces permissions. Les propriétaires peuvent être migrés ; les collaborateurs doivent être créés via une procédure d'invitation et d'acceptation séparée.

## 7. Conséquence sur la stratégie de migration

La migration doit être organisée par lots fonctionnels, pas en une importation globale aveugle :

1. **Identité et espaces** : profils, espaces personnels/professionnels, activités et correspondance des identifiants.
2. **Noyau financier** : comptes, ouvertures, transactions, transferts, compensations, références et rapprochement par compte/devise.
3. **Fonctions de gestion** : budgets, épargne, CRM, devis, factures, paiements, dépenses, fournisseurs, relances et notifications — après extension du schéma Supabase et tests RLS propres à chaque domaine.
4. **Bascule** : uniquement lorsque tous les domaines actifs ont une cible et que les rapports de rapprochement sont sans écart inexpliqué.

Pour chaque lot, produire un export source autorisé, une table de correspondance d'identifiants, un import idempotent, un rapport de comptage, un rapprochement des montants par devise et une procédure de reprise. Les IDs Firestore, Firebase UID, IDs Drizzle et UUID Supabase doivent être conservés dans une table de correspondance explicite jusqu'à la fin de la période de vérification.

## 8. Dépendances d'authentification et pièces jointes

- Le `package.json` contient `firebase` et `firebase-admin`, mais pas `@supabase/supabase-js`. L'authentification frontend Supabase n'est donc pas encore implémentée dans les dépendances de cette branche.
- Le dépôt ne présente pas de module ou de client Cloudflare R2/S3 identifiable dans l'arborescence examinée. Le blueprint Firestore prévoit seulement un champ `attachmentName` pour les écritures ; ce champ est un nom de pièce jointe, pas un emplacement ni une preuve que le fichier binaire est stocké dans Firestore.
- Aucun manifeste Wrangler ou module de stockage R2 n'a été trouvé dans les chemins examinés. Si R2 est provisionné et utilisé en dehors de ce dépôt, il faudra inventorier séparément les buckets, clés d'objets, métadonnées, ACL, URLs signées et règles de rétention avec un accès lecture seule autorisé.

**Conséquence :** le cutover doit traiter l'authentification et le stockage de fichiers comme deux chantiers distincts. Les fichiers binaires ne doivent pas être déduits du seul champ `attachmentName`, ni déplacés ou supprimés automatiquement.

## 9. Contrôles encore impossibles sans accès autorisé aux environnements

Cet inventaire est fondé sur les définitions du dépôt, pas sur des données réellement stockées. Il ne permet pas de connaître :
- le nombre réel d'utilisateurs, espaces et documents ;
- quelles collections contiennent des documents dans le projet Firebase actif ;
- si les données sont réparties entre Firestore et PostgreSQL ;
- si les données PostgreSQL sont complètes, récentes ou utilisées par le déploiement actuel ;
- les champs historiques non conformes au blueprint ;
- les pièces jointes et fichiers stockés hors Firestore ;
- les paramètres réels des projets et des environnements de déploiement.

Ces points nécessitent un accès en lecture seule explicitement autorisé aux environnements concernés. Aucun secret ni export de données ne doit être ajouté au dépôt.

## 10. Décision technique

**Le DDL Supabase v3 n'est pas encore une cible de migration complète pour toutes les fonctionnalités Firestore.** Avant tout remplacement de Firebase, il faut :

- compléter le modèle de données des domaines métier absents ;
- résoudre les écarts de types de comptes, statuts d'écriture et compteurs ;
- définir la table de correspondance des identités et IDs ;
- valider la politique de reprise des montants et soldes ;
- tester le parcours réel Supabase Auth / JWT / PostgREST sur un projet de développement isolé.

Aucun changement de code applicatif ni aucune migration de données n'est autorisé par ce document.


## 11. Addendum — inventaire de la cible Supabase live (19 décembre 2026)

Les sections 1, 5 et 10 décrivent la première cible DDL v3 proposée. Elles sont historiques et ne doivent pas être utilisées comme description du schéma live actuel.

Le schéma Supabase live réconcilié contient 11 tables : `user_profiles`, `workspaces`, `workspace_members`, `business_activities`, `activity_members`, `permission_audit_logs`, `financial_accounts`, `transactions`, `transaction_entries`, `interspace_transfers` et `financial_overdraft_settings`. Les soldes sont dérivés du journal `transactions` / `transaction_entries` et exposés par `account_balances` et `account_available_balances`. Les comptes Mobile Money utilisent `account_type='mobile_money'` avec `provider_code` parmi `orange_money`, `moov_money`, `telecel_money` et `wave`. Le modèle inclut les états `draft`, `pending`, `validated`, `cancelled`, les transferts inter-espaces, les réservations de fonds et les permissions au niveau workspace/activité.

Les 31 migrations exactes ont été restaurées dans Git et leur rejeu sur une stack Supabase locale a réussi. Les tests PostgREST avec JWT réel couvrent maintenant des validations, transferts, contrepassations, rejeux idempotents et scénarios concurrents. Ces tests restent synthétiques et n'importent aucune donnée Firebase.

La cible live ne couvre toujours pas les domaines Firestore budgets, épargne, CRM, devis, factures/avoirs, paiements métier, dépenses, fournisseurs, relances et notifications. Ils doivent être conçus en migrations additives séparées avant de pouvoir désactiver Firestore sans perte fonctionnelle.

Les 11 tables applicatives étaient vides lors du dernier audit. Les deux utilisateurs Auth présents sont des comptes de test confirmés et ne doivent pas être inclus dans une reprise client. Aucun export Firestore, inventaire des données de production ou rapprochement des soldes réels n'a été effectué.

**Conséquence :** le présent document décrit l'inventaire statique du code et du blueprint Firestore, complété par un inventaire structurel du schéma Supabase live. Il ne prouve pas le contenu des bases Firebase/Firestore actives ni la source de vérité effectivement utilisée par chaque déploiement. L'accès en lecture seule aux environnements sources et le rapprochement de données restent des étapes distinctes, soumises à autorisation.
