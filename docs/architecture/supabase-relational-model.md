# Modèle relationnel cible Supabase — Nka Wari

> Statut : proposition de conception logique, non exécutée.  
> Référence : audit statique du dépôt `main` au 19 décembre 2026.  
> Aucun DDL, aucune migration, aucune connexion Supabase et aucune donnée n'ont été modifiés.

## 1. Décision d'architecture

La cible doit être conçue autour de Supabase Auth et PostgreSQL, avec UUID comme identifiants canoniques. Le schéma Drizzle actuel n'est pas directement compatible : `users` utilise un PK `serial` et un `uid` Firebase texte, et les espaces/comptes/écritures utilisent des IDs entiers. Firestore utilise pour sa part des IDs techniques texte.

**Décision proposée : construire un schéma cible v2 en parallèle**, puis migrer avec une table de correspondance. Ne pas convertir les PK existantes en place et ne pas exécuter les scripts SQL historiques avant d'avoir établi l'état réel de la base et un environnement de test.

Le modèle conserve :
- Supabase Auth comme source d'identité ;
- PostgreSQL comme source de vérité des données durables ;
- Express pour les opérations financières atomiques et les traitements privilégiés pendant la transition ;
- RLS pour l'isolation par utilisateur, espace et permission ;
- Cloudflare R2 pour les objets binaires, PostgreSQL ne stockant que leurs métadonnées.

## 2. Principes de modélisation

1. Les PK et FK des nouvelles tables sont des UUID.
2. `profiles.id` référence directement `auth.users.id` ; aucun mot de passe ou secret d'authentification n'est dupliqué.
3. Toute donnée métier appartient explicitement à un espace. Une donnée professionnelle porte aussi son `business_space_id` et, si pertinent, son `activity_id`.
4. Toute valeur monétaire possède un montant `NUMERIC(18,2)` et une devise `XOF | EUR | USD`. Pas de FLOAT/DOUBLE pour les montants.
5. Les soldes de comptes, budgets dépensés, montants payés et soldes fournisseurs sont des projections calculées à partir des événements source. Si un cache est nécessaire, il est maintenu côté serveur et réconciliable.
6. Les écritures financières validées sont append-only. Une correction produit une compensation, jamais une modification/suppression de l'écriture d'origine.
7. Les opérations multi-objets qui changent simultanément un document commercial et le grand livre s'exécutent dans une seule transaction SQL.
8. Les références séquentielles sont allouées côté serveur avec un compteur verrouillé transactionnellement et une contrainte UNIQUE.
9. Une clé d'idempotence est obligatoire pour les commandes financières réessayables.
10. Les données d'un espace professionnel ne sont accessibles qu'à son propriétaire ou à un collaborateur actif doté des permissions requises.

## 3. Identité, espaces et permissions

| Table | Colonnes principales | Règles |
|---|---|---|
| `profiles` | `id UUID PK`, `email`, `full_name`, `default_currency`, timestamps | `id = auth.users.id`. Une ligne créée/maintenue par trigger ou backend de confiance. |
| `personal_spaces` | `id`, `owner_user_id`, `label`, `primary_currency`, timestamps | UNIQUE(owner_user_id) : un seul espace personnel par utilisateur. |
| `business_spaces` | `id`, `owner_user_id`, `name`, `legal_form`, `ifu_number`, `rccm_number`, `country_code`, `primary_currency`, timestamps | Plusieurs espaces professionnels possibles par propriétaire. |
| `activities` | `id`, `business_space_id`, `code`, `name`, `sector`, `is_active` | FK vers business_spaces ; UNIQUE(business_space_id, normalized_code). |
| `workspace_members` | `id`, `business_space_id`, `user_id`, `role`, `status`, `invited_by`, timestamps | UNIQUE(business_space_id,user_id). Le propriétaire reste distinct du collaborateur invité. |
| `workspace_member_permissions` | `id`, `membership_id`, `permission_key`, `effect`, timestamps | UNIQUE(membership_id,permission_key). Permissions explicites par action/module ; priorité DENY si effet ALLOW/DENY est retenu. |

Rôles de base : `OWNER`, `ADMIN`, `ACCOUNTANT`, `MEMBER`. Les permissions personnalisées restent possibles, conformément au choix de gestion personnalisée déjà retenu. Les autorisations ne doivent pas être décidées à partir d'un JSON libre fourni par le navigateur.

Pour l'espace personnel, l'accès est limité au propriétaire. Pour les espaces professionnels, une fonction SQL de vérification d'accès doit déterminer propriétaire/membre actif/permission avant d'autoriser la lecture ou l'écriture.

## 4. Trésorerie et journal financier

| Table | Colonnes principales | Règles |
|---|---|---|
| `financial_accounts` | `id`, `owner_user_id`, `personal_space_id NULL`, `business_space_id NULL`, `activity_id NULL`, `name`, `account_kind`, `provider_name`, `currency`, `is_archived`, timestamps | CHECK : exactement un espace personnel ou professionnel. Activité cohérente avec l'espace professionnel. |
| `document_counters` | `id`, `business_space_id/personal_space_id`, `doc_type`, `period_year`, `last_value` | UNIQUE(scope,doc_type,period_year), incrément sous verrou SQL. |
| `transfers` | `id`, `owner_user_id`, `source_account_id`, `target_account_id`, `transfer_group_id`, `reference_code`, `amount`, `currency`, `idempotency_key`, `occurred_at` | Comptes distincts, même devise, montant positif, source et cible accessibles, idempotence UNIQUE. |
| `transactions` | `id`, `owner_user_id`, `account_id`, espace, activité, `direction`, `entry_kind`, `amount`, `currency`, `category`, `label`, `channel`, `status`, `reference_code`, `transfer_id`, `reversal_of_id`, `idempotency_key`, `occurred_at` | Journal append-only. CHECK montant positif, devises autorisées, cohérence compte/espace/devise. UNIQUE idempotency_key dans son périmètre. Une seule compensation par écriture source si la règle métier le confirme. |

### Invariants du journal

- Les montants sont strictement positifs ; le sens est porté par `direction`.
- Le solde d'un compte est calculé à partir des écritures validées de ce compte et de sa devise.
- Une écriture de transfert débit et une écriture crédit sont créées dans la même transaction SQL ; elles partagent le groupe et le montant/devise.
- Les transferts entre devises différentes sont interdits dans le modèle actuel. Une opération de change nécessiterait un modèle dédié avec taux, frais et deux devises, pas un transfert ordinaire.
- Les écritures validées ne peuvent pas être UPDATE/DELETE par le rôle applicatif. Une fonction contrôlée ajoute une écriture de compensation.
- Les contraintes de cohérence inter-tables (compte, propriétaire, espace, activité, devise) doivent être garanties par clés étrangères composites et/ou fonctions transactionnelles, pas seulement par validation React.

## 5. Budgets et épargne

| Table | Colonnes principales | Règles |
|---|---|---|
| `budgets` | `id`, `owner_user_id`, `personal_space_id NULL`, `business_space_id NULL`, `name`, `category`, `allocated_amount`, `currency`, `period_kind`, `period_start`, `period_end`, `rollover`, `alert_thresholds`, timestamps | Exactement un espace ; montant alloué positif ou nul ; période explicite et valide. |
| `savings_goals` | `id`, espace, `title`, `mode`, `linked_account_id NULL`, `target_amount`, `currency`, `target_date`, timestamps | Mode `VIRTUAL_ENVELOPE` ou `LINKED_ACCOUNT`. Compte lié dans le même espace et même devise. |
| `savings_contributions` | `id`, `goal_id`, `amount`, `currency`, `contributed_at`, `note`, `created_by`, `idempotency_key` | Historique append-only ; devise identique à l'objectif. |

Le montant `spent` d'un budget est une projection de transactions de dépenses validées, filtrées par période, catégorie, espace et devise. Il ne doit pas être accepté comme valeur d'autorité envoyée par le client.

Pour une enveloppe virtuelle, une contribution ne modifie pas le solde bancaire/caisse. Pour un objectif lié à un compte réel, le montant affiché est calculé depuis ce compte ou une règle de sous-allocation clairement définie. Il ne faut jamais additionner le compte et les contributions comme s'il s'agissait de deux actifs distincts.

## 6. CRM et facturation

| Table | Colonnes principales | Règles |
|---|---|---|
| `contacts` | `id`, `business_space_id`, `activity_id`, `name`, `contact_kind`, `company_name`, `type`, `pipeline_status`, coordonnées, `notes`, timestamps | Espace et activité vérifiés ; email/téléphone normalisés autant que possible. |
| `quotes` | `id`, `business_space_id`, `activity_id`, `contact_id NULL`, `reference`, `client_snapshot`, `status`, `currency`, `subtotal`, `discount_total`, `tax_total`, `total_amount`, `issued_at`, `valid_until`, `payment_conditions`, timestamps | Référence UNIQUE par espace. Le snapshot conserve le nom/adresse du client tel qu'émis. |
| `quote_lines` | `id`, `quote_id`, `position`, `description`, `quantity`, `unit_price`, `line_total` | Quantité positive ; prix et total exacts ; ordre stable. |
| `invoices` | `id`, `business_space_id`, `activity_id`, `contact_id NULL`, `source_quote_id NULL`, `corrects_invoice_id NULL`, `reference`, `document_kind`, `invoice_type`, `status`, `currency`, totaux, `issued_at`, `due_date`, `locked_at`, timestamps | UNIQUE référence par espace ; un devis source ne peut générer qu'une facture standard, sauf règles explicites d'acompte/solde. Un avoir référence le document corrigé. |
| `invoice_lines` | `id`, `invoice_id`, `position`, `description`, `quantity`, `unit_price`, `line_total` | Copie figée des lignes au moment de l'émission/conversion. |
| `business_payments` | `id`, `business_space_id`, `activity_id`, `invoice_id NULL`, `destination_account_id NULL`, `reference`, `method`, `amount`, `fees`, `currency`, `status`, `paid_at`, `idempotency_key`, `ledger_transaction_id NULL`, `fee_transaction_id NULL` | Référence/idempotence uniques. Pas d'écriture de journal pour un paiement en attente/échoué. Compte et devise cohérents. |
| `business_expenses` | `id`, `business_space_id`, `activity_id`, `supplier_id NULL`, `label`, `category`, `stage`, `amount`, `currency`, `channel`, `status`, `occurred_at`, `financial_account_id NULL`, `ledger_transaction_id NULL` | Une dépense prévue/engagée n'est pas une sortie de trésorerie. Le lien au journal apparaît lorsqu'elle est effectivement payée. |

Le modèle historique de `QuoteLineItem` est actuellement simple (description, quantité, prix unitaire). Les colonnes taxes/remises ci-dessus sont une capacité cible à confirmer fonctionnellement avant DDL ; elles ne sont pas présentées comme déjà présentes dans Firestore.

### Conversion devis → facture

Une fonction transactionnelle :
1. verrouille le devis et vérifie son espace, son statut et l'absence de facture déjà créée ;
2. alloue la référence de facture ;
3. crée la facture et copie toutes les lignes dans `invoice_lines` ;
4. enregistre les totaux et un snapshot client ;
5. passe le devis à `CONVERTED` ;
6. valide le tout en une seule transaction.

Le flux Firestore actuel crée la facture et change le statut du devis dans une transaction, mais ne copie pas les lignes du devis dans la facture. La migration ne doit pas reproduire cette perte.

### Paiements et frais

Pour un encaissement confirmé, la fonction transactionnelle enregistre le paiement, contrôle le montant restant, crée l'écriture crédit du compte de destination et met à jour la projection de paiement de la facture. Si des frais sont imputés au commerçant, créer une écriture de frais distincte (débit) et créditer le compte du montant net selon la convention retenue. Le modèle doit documenter si `amount` représente le montant brut payé par le client ou le net reçu.

Les statuts `PENDING` et `FAILED` ne modifient pas les montants encaissés. Les remboursements doivent être des événements explicites et des écritures compensatoires, pas une réécriture du paiement d'origine.

### Avoirs

Un avoir est un document lié à la facture corrigée, avec lignes et montant explicites. Il ne doit pas être automatiquement marqué comme paiement reçu. Pour une facture partiellement payée, le calcul du montant d'avoir, le remboursement éventuel et les écritures de correction nécessitent une règle métier validée. Le comportement Firestore actuel interdit l'avoir si la facture est soldée ; ce cas doit être réexaminé, et non implicitement étendu.

## 7. Fournisseurs, relances, notifications et fichiers

| Table | Colonnes principales | Règles |
|---|---|---|
| `suppliers` | `id`, `business_space_id`, `name`, `category`, coordonnées, timestamps | UNIQUE éventuelle par espace et identifiant métier choisi. |
| `supplier_bills` | `id`, `supplier_id`, `business_space_id`, `business_expense_id NULL`, `reference`, `currency`, `total_amount`, `due_date`, `status`, timestamps | Une facture fournisseur porte une dette ; total payé calculé par paiements associés. |
| `supplier_payments` | `id`, `supplier_bill_id`, `financial_account_id`, `amount`, `currency`, `paid_at`, `reference`, `idempotency_key`, `ledger_transaction_id` | Chaque paiement partiel est un événement distinct et génère une sortie de trésorerie atomique. |
| `reminder_logs` | `id`, `business_space_id`, `invoice_id`, `stage`, `channel`, `status`, `attempted_at`, `result`, `created_by` | Journaliser un rappel manuel n'équivaut pas à envoyer un message. |
| `notifications` | `id`, `user_id`, `business_space_id NULL`, `type`, `title`, `message`, `read_at`, `created_at` | L'utilisateur destinataire est explicite ; marquage lu limité au propriétaire de la notification. |
| `storage_objects` | `id`, `owner_user_id`, espace, `bucket`, `object_key`, `original_name`, `mime_type`, `size_bytes`, `checksum`, `visibility`, `created_at`, `deleted_at` | Bucket privé par défaut ; clé non fournie librement par le client ; URL présignée courte délivrée après autorisation. |

Les dépenses récurrentes, budgets de projet, équipe complète, abonnements, calendrier fiscal et états de synchronisation Mobile Money sont à traiter dans une phase fonctionnelle séparée. Leur présence dans les types TypeScript ne suffit pas à établir le contrat persistant.

## 8. Tables techniques et migration

### Idempotence

Prévoir une table `idempotency_keys` (ou des colonnes uniques propres aux commandes) :
- `owner_user_id`, `scope_id`, `operation_key`, `request_hash`, `status`, `response_payload`, timestamps ;
- UNIQUE sur le périmètre et la clé ;
- même clé + même empreinte = retourner le résultat précédent ;
- même clé + empreinte différente = conflit.

Ne jamais accepter une clé d'idempotence qui permet à un utilisateur de récupérer le résultat d'un autre utilisateur.

### Correspondance des identifiants historiques

Prévoir `migration_id_map` isolée :
- `source_system` (`FIRESTORE` ou ancien PostgreSQL) ;
- `source_collection` / `source_table` ;
- `source_id` texte ;
- `target_table`, `target_id` UUID ;
- `source_hash`, `migration_status`, `error_code`, timestamps ;
- UNIQUE(source_system,source_collection,source_id) et UNIQUE(target_table,target_id).

La migration doit être idempotente, journalisée et réconciliable. Importer d'abord les identités/espaces/comptes, puis les activités, documents et enfin les écritures/relations, avec une résolution des références en plusieurs passes si nécessaire.

## 9. RLS, rôles SQL et fonctions privilégiées

- Activer RLS sur toutes les tables exposées au client.
- Le client authentifié ne choisit jamais librement `owner_user_id` ou `user_id` ; ils sont dérivés de `auth.uid()` côté SQL/backend.
- Les espaces personnels sont accessibles uniquement au propriétaire.
- Les espaces professionnels sont accessibles au propriétaire et aux membres actifs selon les permissions.
- Les tables enfants héritent de l'autorisation via l'espace parent ; ne pas faire confiance à un `business_space_id` envoyé seul.
- Les écritures validées du journal ne reçoivent pas de droits UPDATE/DELETE pour le rôle applicatif.
- Les fonctions `SECURITY DEFINER`, si nécessaires, fixent explicitement un `search_path` sûr, valident `auth.uid()` et vérifient l'espace/permission avant toute mutation.
- La clé `service_role` ne se trouve jamais dans le navigateur.
- Les rôles SQL et les politiques RLS sont testés avec des utilisateurs distincts et des accès interdits, pas seulement avec le propriétaire.

## 10. Index et contraintes minimales

- Index sur toutes les FK fréquemment jointes.
- Index `transactions(account_id, occurred_at)`, `transactions(business_space_id, occurred_at)`, `transactions(personal_space_id, occurred_at)`.
- Index `quotes(business_space_id, issued_at)`, `invoices(business_space_id, due_date)`, `business_payments(invoice_id, paid_at)`.
- Index `notifications(user_id, read_at, created_at)`.
- UNIQUE sur références documentaires par espace/type/période.
- CHECK montants >= 0 ou > 0 selon la nature de la colonne ; `fees <= amount` si amount est brut.
- CHECK exactement un scope personnel/professionnel lorsque les deux FK sont utilisées.
- FK composites pour assurer qu'un compte, une activité, une facture ou un paiement appartient bien au même espace et à la même devise.
- `ON DELETE RESTRICT` pour documents financiers et écritures ; préférer archivage/soft delete des objets métier. Les dépendances non financières peuvent avoir des règles plus souples après audit.

## 11. Points à valider avant DDL

Ces points sont des décisions de produit/comptabilité, pas des détails à inventer dans le SQL :

1. **Montants XOF** : l'interface actuelle et le schéma utilisent deux décimales. Confirmer si la règle produit autorise les fractions de FCFA ou si XOF doit être arrondi à l'unité, tout en conservant EUR/USD à deux décimales.
2. **Paiement et frais** : préciser si le montant saisi est brut client ou net reçu, et comment les frais sont comptabilisés.
3. **Avoir partiellement payé** : déterminer si l'avoir annule seulement le solde restant, déclenche un remboursement, ou les deux.
4. **Facture** : valider les lignes, taxes, remises, mentions obligatoires et snapshots avant émission.
5. **Épargne liée** : définir si le compte réel lié représente l'objectif entier ou une sous-allocation ; aucune double comptabilisation.
6. **Dépenses fournisseur** : confirmer le lien entre dépense métier, facture fournisseur et paiements partiels.
7. **Collaborateurs** : confirmer le catalogue exhaustif des permissions par module/action et la priorité entre refus et autorisations.
8. **Historique existant** : inspecter des exemples réels anonymisés de documents Firestore avant de figer les colonnes et la migration.

## 12. Ordre de réalisation proposé

- Étape 1 : valider ce modèle logique et les sept points métier ci-dessus.
- Étape 2 : concevoir le DDL Supabase v2, contraintes, index, fonctions et RLS sans l'exécuter.
- Étape 3 : faire une revue statique et générer un plan de tests.
- Étape 4 : appliquer uniquement sur un projet Supabase de développement/staging distinct.
- Étape 5 : tester Auth, RLS, concurrence, idempotence, journal, paiements, devis/factures, R2 et migration.
- Étape 6 : préparer la migration des données et la réconciliation.
- Étape 7 : basculer la production uniquement après approbation explicite.

**Aucune migration SQL ne doit être écrite/exécutée contre la production sur la base de ce seul document.**
