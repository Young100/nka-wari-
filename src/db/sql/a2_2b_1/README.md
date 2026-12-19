# Nka Wari — Scripts SQL officiels A2.2b-1 (`src/db/sql/a2_2b_1/`)

Ce répertoire contient les scripts SQL officiels, autonomes et versionnés du lot **A2.2b-1** pour **PostgreSQL 18.7** (références financières `NW`, transferts mono-devise `TRF` Modèle A et activités `ACT`, intégrité référentielle et triggers différés).

> **STATUT ACTUEL : CONSOLIDÉ POUR AUDIT STATIQUE — NON EXÉCUTÉ**
> Aucun script de ce répertoire n'est exécuté automatiquement par `npm run build`, `npm run dev` ou `npm start`, et aucune migration ne doit être appliquée sans validation préalable sur base de test isolée et autorisation explicite.

---

## 1. Inventaire et rôle des fichiers

| Ordre | Fichier | Rôle exact | Exécution / État |
| :---: | :--- | :--- | :--- |
| **0** | `000_preflight_readonly.sql` | Précontrôles exclusivement en lecture seule (`BEGIN READ ONLY; ... ROLLBACK;`). Exige PostgreSQL `18.7+` dans la branche `18.x` (`[180007..189999]`), distingue l'état de migration (`PRE_PHASE1` / `POST_PHASE1` / `POST_PHASE2`), vérifie structurellement `uq_transactions_reversal_of_id`, l’identité `SMALLINT[]` (`conkey`/`confkey` vs `attnum`) des 4 FK `user_id`, des 3 FK espaces dans l'ordre topologique enfant -> parent (`transactions.business_space_id`, `financial_accounts.business_space_id`, `financial_accounts.personal_space_id`) et de la FK `public.transactions.account_id -> public.financial_accounts` (sans dépendre du nom de contrainte, avec rejet strict de `ON DELETE <> RESTRICT` dont `CASCADE` dès `PRE_PHASE1`), les index cibles déjà présents, les NULL structurels, `occurred_at` fini/UTC `[2000..9999]`, codes `ACT`, transferts bilatéraux et capacités `<= 999999`. | Exécutable à tout moment sans modifier la base. |
| **1** | `001_phase1_foundation.sql` | **Phase 1** (sous `ai_studio_admin`, PostgreSQL `18.7..18.x`) : précontrôles bloquants (dont `uq_transactions_reversal_of_id`, les 4 FK `user_id` et les 3 FK espaces par comparaison `SMALLINT[]`), sécurisation des schémas (`public` + `nkawari_internal`), colonnes de transition nullable, clés uniques composites, remplacement vérifié sans fenêtre non protégée des 4 FK `user_id` et des 3 FK espaces (ordre enfant -> parent) par `ON DELETE RESTRICT` dès la Phase 1, tables `document_counters`/`transfers`/archive `ACT`, précontrôle `Bloc 2`, backfills initiaux `ACT`/`NW`/`TRF`/compteurs, contraintes transitoires, création structurellement idempotente des index, `fn_allocate_document_reference()`, `fn_create_transfer_atomic()` et privilèges minimaux. | **NE PAS EXÉCUTER** sans snapshot préalable et respect de la condition `ACT` ci-dessous. |
| **2** | `002_phase2_backfill_and_constraints.sql` | **Phase 2** (sous `ai_studio_admin`, PostgreSQL `18.7..18.x`) : précontrôle vérifiant `ON DELETE RESTRICT` (`SMALLINT[]`) sur les 4 FK `user_id`, les 3 FK espaces et `transactions.account_id`, précontrôles delta (`Bloc C`), backfills delta `NW`/`TRF`/`ACT`, passage `NOT NULL` (`scope_id`, `reference_code`, `occurred_at`), `CHECK` stricts protégés par `CASE`, vérification structurelle des index (`uq_transactions_scope_reference_code` partiel, `uq_transactions_transfer_group_direction`), détection structurelle et remplacement sans fenêtre non protégée de `transactions.account_id` -> `fk_tx_account_composite` (aucun `DROP CONSTRAINT IF EXISTS` aveugle) et des FK espaces composites (ordre enfant -> parent, skip si déjà conforme), blocage des mutations directes, trigger différé `fn_verify_transfer_two_legs()` (`SECURITY DEFINER` durci sous `ai_studio_admin`) et `ANALYZE`. | **INTERDIT** avant déploiement et validation complète de **A2.2b-2.3**. |
| **3** | `004_transfer_idempotency.sql` | **Lot 2.3-C.1** (sous `ai_studio_admin`, PostgreSQL `18.7..18.x`) : précontrôles (version PG 18.7+, rôles, tables Phase 1, `fn_allocate_document_reference`, index unique valide `uq_transfers_transfer_group_id`), remplacement de `public.fn_create_transfer_atomic()` avec verrou d’idempotence `pg_advisory_xact_lock`, détection de rejeu (Situation A) vs conflit d’idempotence `23505` (Situation B), vérification d’intégrité complète `XX001` des écritures liées et post-contrôle sécurité `SECURITY DEFINER`. | **NE PAS EXÉCUTER** avant `001` et `002` ni sans autorisation explicite. |
| **4** | `005_transfer_error_codes_alignment.sql` | **Lot C-FIX-2 / C-FIX-3** (sous `ai_studio_admin`, PostgreSQL `18.7..18.x`) : précontrôles bloquants sur tables socle, `uq_transfers_transfer_group_id`, protections Phase 2 (`002`) et application préalable vérifiée de `004` (`pg_advisory_xact_lock` + `uq_transfers_transfer_group_id`) ; aligne explicitement les SQLSTATE de `fn_create_transfer_atomic()` (`23514 -> P0001` sur paramètres invalides, `23514 -> XX001` sur `scope_id` absent) et de `fn_allocate_document_reference()` (gardes `NULL` `22004` restaurées, année UTC hors `[2000..9999]` `23514 -> P0001`, attachement explicite `CONSTRAINT = 'chk_document_counters_last_value'` sur saturation `999999`). | **OBLIGATOIREMENT APRÈS `004`**. Exécuter `004` après `005` écraserait l’alignement des SQLSTATE. |
| **5** | `006_compensation_lock_security_definer.sql` | **Lot A / SETUP-PLAN-05.2** (sous `ai_studio_admin`, PostgreSQL `18.7..18.x`) : précontrôles complets (attributs `ai_studio_app_user`, appartenances récursives `pg_auth_members`, privilèges hérités schémas/tables/colonnes, propriété et RLS de `public.transactions`, triggers Phase 2, exactitude des 16 types SQL retournés + `user_id`), crée `public.fn_lock_transaction_for_compensation(INTEGER, INTEGER)` (`VOLATILE SECURITY DEFINER`, `search_path=pg_catalog, pg_temp`, contrôle `nkawari.auth_user_id` inconditionnel `42501`, projection minimale de 16 colonnes, `FOR UPDATE`), puis post-contrôle signature/ACL/privilèges. **Zéro `UPDATE`/`DELETE`/`TRUNCATE` accordé sur `public.transactions`.** | **PRÉPARÉ — NON EXÉCUTÉ**. Obligatoirement après `005` (et `002` POST_PHASE2). |
| **—** | `003_rollback_and_recovery.md` | Procédure de sauvegarde (`pg_dump` / snapshot Cloud SQL / PITR), conditions d'arrêt, distinction rollback transactionnel vs restauration post-commit, limites et RPO (sans suppression forcée d'espace). | Document opérationnel de référence. |
| **—** | `README.md` | Présent guide : ordre d'exécution strict (`drizzle/0001 → 000 → 001 → 000 → 002 → 000 → 004 → 005 → 006`), prérequis, politique PostgreSQL 18.7..18.x, protection `ON DELETE RESTRICT`, index unifié `uq_transactions_scope_reference_code`, décision `ACT`, étapes interdites. | Documentation de référence. |

---

## 2. Ordre d'exécution et dépendances strictes

L'enchaînement obligatoire des opérations de campagne (une fois autorisé) est strictement **`drizzle/0001 → 000 → 001 → 000 → 002 → 000 → 004 → 005 → 006`** (chaîne de migrations hors préflights intermédiaires : `000 → 001 → 002 → 004 → 005 → 006`) :

1. **Prérequis existants** :
   - `drizzle/0001_uq_transactions_reversal_of_id.sql` déjà appliqué (index unique partiel `uq_transactions_reversal_of_id` valide sur `(reversal_of_id) WHERE reversal_of_id IS NOT NULL` et 0 doublon sur `reversal_of_id`).
   - Socle applicatif **A2.2b-2.2** et module de classification fail-closed (`src/db/pg-errors.ts`, `src/server/modules/ledger/ledger.service.ts`) déployés.
   - Rôles PostgreSQL `ai_studio_admin` (propriétaire des objets) et `ai_studio_app_user` (rôle applicatif sans `SUPERUSER`, `CREATEDB`, `CREATEROLE`, `REPLICATION`, `BYPASSRLS`, sans appartenance directe ou indirecte à `ai_studio_admin` ni aux rôles prédéfinis privilégiés).
2. **Contrôle lecture seule — `000_preflight_readonly.sql`** : exécuter avant toute migration. En cas d'erreur, corriger les données ou l'index manquant explicitement sans reconstruction automatique.
3. **Sauvegarde Phase 1** : snapshot Cloud SQL + `pg_dump` vérifié (voir `003_rollback_and_recovery.md`).
4. **Exécution `001_phase1_foundation.sql`** (en tant que `ai_studio_admin`) :
   - *Attention* : respecter la condition préalable `ACT` documentée en Section 4.
   - *Contrôle entre étapes* : relancer `000_preflight_readonly.sql` (doit détecter l’état `POST_PHASE1` sans erreur).
5. **Implémentation et déploiement de A2.2b-2.3** (`spaces.router.ts`, `ledger.service.ts`, `ledger.router.ts`), validé sur base de test avec Phase 1 + Phase 2 actives.
6. **Gel complet des écritures + Sauvegarde Phase 2** : snapshot Cloud SQL + `pg_dump` vérifié.
7. **Exécution `002_phase2_backfill_and_constraints.sql`** (en tant que `ai_studio_admin`) :
   - *Contrôle entre étapes* : relancer `000_preflight_readonly.sql` (doit détecter l’état `POST_PHASE2` sans erreur) et vérifier les triggers `trg_transfers_block_direct_mutation`, `trg_transfers_verify_two_legs` et les FK composites `fk_tx_account_composite`, `fk_tx_transfer_composite`.
8. **Exécution `004_transfer_idempotency.sql`** (en tant que `ai_studio_admin`) :
   - *Prérequis* : `001` et `002` appliqués, index unique valide `uq_transfers_transfer_group_id` présent.
   - *Contrôle entre étapes* : vérifier que `public.fn_create_transfer_atomic()` est `SECURITY DEFINER`, détenue par `ai_studio_admin`, avec `search_path=pg_catalog, pg_temp` et `pg_advisory_xact_lock`.
9. **Exécution `005_transfer_error_codes_alignment.sql`** (en tant que `ai_studio_admin`) :
   - *Prérequis strict* : **`004` doit impérativement avoir été appliquée avant `005`** (la migration `005` vérifie ce prérequis dans son bloc `DO $$` et échoue si `004` ou `002` manque). Ne jamais ré-exécuter `004` après `005`.
   - *Contrôle post-exécution* : vérifier les propriétés `SECURITY DEFINER` des deux fonctions (`prosecdef = true`, `OWNER = ai_studio_admin`, `EXECUTE` accordé uniquement à `ai_studio_app_user`).
10. **Exécution `006_compensation_lock_security_definer.sql`** (en tant que `ai_studio_admin`) :
    - *Prérequis strict* : `002` (`POST_PHASE2`) et `005` appliquées, aucun `UPDATE`/`DELETE`/`TRUNCATE`/`REFERENCES`/`TRIGGER` accordé à `ai_studio_app_user` sur `public.transactions`.
    - *Contrôle post-exécution* : vérifier les 16 colonnes retournées, `provolatile = 'v'`, `prosecdef = true`, `OWNER = ai_studio_admin`, ACL limitée au propriétaire et à `ai_studio_app_user`, puis valider sur base de test PostgreSQL 18.7 isolée (10 tests négatifs Lot A + Section 6 `POST_PHASE2`) avant toute autorisation hors campagne.

---

## 3. Compatibilité PostgreSQL 18.7 & cohérence structurelle

### Politique de version PostgreSQL (`[180007..189999]`)
Les trois scripts SQL exigent `server_version_num` dans `[180007..189999]` : PostgreSQL `18.6` et inférieurs sont refusés, PostgreSQL `18.7+` (branche `18.x`) est accepté, et PostgreSQL `19.0+` est refusé tant qu'une nouvelle campagne de validation n'a pas été exécutée.

### Correctifs PostgreSQL 18.7 intégrés (Campagne initiale + Lot 0.3)
Les correctifs initiaux issus de la campagne PostgreSQL 18.7 **et les quatre correctifs ciblés du Lot 0.3** sont intégrés :

1. **`pg_catalog.substring(expression, start, length)`** : remplacement intégral des appels invalides `pg_catalog.substring(... FROM ... FOR ...)` par la syntaxe à virgules compatible `pg_catalog`.
2. **Détection dynamique de `transactions.reference_code`** : dans `000_preflight_readonly.sql` et à l'Étape 1 de `001_phase1_foundation.sql`, interrogation préalable via `pg_catalog.pg_attribute` et exécution dynamique par `EXECUTE`.
3. **Parenthésage PL/pgSQL `IF (CASE ... END) THEN`** : appliqué dans `fn_verify_transfer_two_legs()` (`002_phase2_backfill_and_constraints.sql`).
4. **Comparaison structurelle des FK par `SMALLINT[]` (`conkey`/`confkey` vs `pg_attribute.attnum`) [Lot 0.3 — P0 #1]** : suppression totale des 16 occurrences `ARRAY_AGG(ARRAY(...))[1]` (qui produisaient un tableau 2D retournant `NULL` sur `[1]`). Chaque vérification de FK dans `000`, `001` et `002` valide `v_con_count = 1`, vérifie la table et le schéma parents (`public.*`), reconstruit `v_conkey` et `v_confkey` en `SMALLINT[]` ordonné via `pg_catalog.array_agg(a.attnum ORDER BY k.ord)` sur `pg_catalog.unnest(...) WITH ORDINALITY`, rejette les colonnes supprimées via `pg_catalog.cardinality(...)` et compare exactement aux `attnum` attendus sans conversion `TEXT[]`.
5. **Exécution du trigger différé `fn_verify_transfer_two_legs()` en `SECURITY DEFINER` durci [Lot 0.3 — P0 #2]** :
   - *Choix d'architecture (Option B retenue)* : le trigger pose des verrous `SELECT ... FOR UPDATE` sur `public.transfers` et `public.transactions` dans l'ordre canonique (`financial_accounts -> transfers -> transactions`) au moment du `COMMIT` (`DEFERRABLE INITIALLY DEFERRED`). L'Option A (`SECURITY INVOKER` sans `FOR UPDATE` ou en `FOR SHARE`) a été écartée car elle affaiblirait la sérialisation contre les accès concurrents sous `READ COMMITTED` et nécessiterait des privilèges supplémentaires sur `transactions`.
   - *Durcissement* : `fn_verify_transfer_two_legs()` est détenue par `ai_studio_admin`, fixée avec `SET search_path = pg_catalog, pg_temp`, entièrement qualifiée par schéma (`public.*`, `pg_catalog.*`), révoquée pour `PUBLIC` et `ai_studio_app_user` (`REVOKE ALL ON FUNCTION ...`), protégée contre tout contexte de déclenchement invalide (`TG_WHEN = 'AFTER'`, `TG_LEVEL = 'ROW'`, `TG_TABLE_SCHEMA = 'public'`, `TG_TABLE_NAME IN ('transfers', 'transactions')`), et applique un garde-fou applicatif `nkawari.auth_user_id = v_tr.user_id` lorsque `SESSION_USER = 'ai_studio_app_user'`. Aucun privilège `UPDATE`/`DELETE` n'est accordé à `ai_studio_app_user` sur `public.transfers` (qui conserve uniquement `SELECT`).
6. **Ordre topologique harmonisé et remplacement structurel de `transactions.account_id` [Lot 0.3 — P1 #1 & P2 #1]** :
   - Les 3 FK espaces sont vérifiées et traitées partout (`000`, `001`, `002`) dans l'ordre enfant -> parent : `transactions.business_space_id` -> `financial_accounts.business_space_id` -> `financial_accounts.personal_space_id`.
   - Dans `002_phase2_backfill_and_constraints.sql`, `transactions.account_id` est d'abord contrôlée structurellement à l'Étape 0 et à l'Étape 3 (sans aucun `DROP CONSTRAINT IF EXISTS` codé en dur), puis `fk_tx_account_composite` est ajoutée **avant** la suppression dynamique (`EXECUTE pg_catalog.format(... DROP CONSTRAINT %I)`) de l'ancienne contrainte identifiée par son `conname` exact, suivie d'une assertion immédiate et finale.
7. **Vérification structurelle préflight de `transactions.account_id` [Lot 0.3.1 — P2 B-NEG-12]** :
   - `000_preflight_readonly.sql` vérifie désormais structurellement par `SMALLINT[]` la FK `public.transactions.account_id -> public.financial_accounts` dans les 3 états (`PRE_PHASE1` et `POST_PHASE1` : `(account_id) -> (id)` ; `POST_PHASE2` : `(account_id, user_id, space_type, scope_id) -> (id, user_id, space_type, scope_id)`), sans dépendre d'un nom de contrainte codé en dur, en distinguant explicitement FK absente (`count = 0`), FK ambiguë (`count > 1`) et FK mal configurée (schéma/table parente erronée, non validée, colonne supprimée/invalide ou action `ON DELETE <> RESTRICT` dont `CASCADE` rejetée dès `PRE_PHASE1`).

### Structure cible unifiée de `uq_transactions_scope_reference_code`
- **Cible unique (`src/db/schema.ts`, Phase 1 et Phase 2)** : index unique partiel B-tree `ON public.transactions (user_id, space_type, scope_id, reference_code) WHERE reference_code IS NOT NULL`.
- **Justification et conséquences sur les valeurs `NULL`** :
  - En Phase 1 (fenêtre transitoire où `reference_code` et `scope_id` sont encore nullables), le prédicat `WHERE reference_code IS NOT NULL` exclut de l'index toute ligne non encore référencée (`reference_code IS NULL`) tout en garantissant l'unicité stricte de chaque référence `NW` non nulle dans son compartiment `(user_id, space_type, scope_id)`.
  - En Phase 2, `scope_id` et `reference_code` deviennent `NOT NULL` (renforcés par `chk_transactions_space_scope` et `chk_transactions_reference_strict`) : aucune ligne ne possède plus de `NULL`, si bien que l'index partiel couvre 100 % de la table sans nécessiter de suppression/reconstruction (`DROP INDEX` / `CREATE INDEX`) ni risquer de collision inter-espaces.
  - Les trois index `uq_activities_business_space_code_norm`, `uq_transactions_scope_reference_code` et `uq_transactions_transfer_group_direction` font l'objet d'une vérification structurelle complète dans `pg_catalog` avant création (skip uniquement si définition strictement identique, erreur explicite sinon).

### Protection de l'historique financier : harmonisation `ON DELETE RESTRICT` (Lot 0.2 + Lot 0.3)
- **Relations protégées** (en complément des 4 relations `user_id -> users(id)`, de `transactions.account_id` et des FK de `transfers`/`document_counters`) :
  1. `transactions.business_space_id -> business_spaces(id)` (`transactions_business_space_id_business_spaces_id_fk` en Phase 1, puis `fk_tx_business_restrict` sur `(business_space_id, user_id)` en Phase 2) ;
  2. `financial_accounts.business_space_id -> business_spaces(id)` (`financial_accounts_business_space_id_business_spaces_id_fk` en Phase 1, puis `fk_fa_business_restrict` sur `(business_space_id, user_id)` en Phase 2) ;
  3. `financial_accounts.personal_space_id -> personal_spaces(id)` (`financial_accounts_personal_space_id_personal_spaces_id_fk` en Phase 1, puis `fk_fa_personal_restrict` sur `(personal_space_id, user_id)` en Phase 2).
- **Moment d'installation et continuité sans fenêtre non protégée** :
  - `src/db/schema.ts` déclare `onDelete: 'restrict'` sur ces trois relations afin d'aligner Drizzle dès l'origine.
  - Dès `001_phase1_foundation.sql` (Étape 4b, dans l'ordre enfant -> parent `transactions` puis `financial_accounts`, avant les backfills), chaque contrainte est identifiée par `SMALLINT[]` dans `pg_catalog.pg_constraint` (table enfant, table parente, colonnes exactes par `attnum`, nom canonique ou variante PostgreSQL `*_fkey` documentée), recréée en `ON DELETE RESTRICT` **avant** suppression de l'ancienne contrainte `CASCADE` (via nom temporaire si même nom canonique, puis `RENAME CONSTRAINT`), et immédiatement vérifiée par assertion. Aucune fenêtre sans protection `RESTRICT` n'existe entre Phase 1 et Phase 2 ni pendant l'exécution DDL.
  - Dans `002_phase2_backfill_and_constraints.sql` : l'Étape 0 exige que ces trois relations, les 4 FK `user_id` et `transactions.account_id` soient déjà `ON DELETE RESTRICT` ; l'Étape 3 contrôle leur identité structurelle `SMALLINT[]`, ajoute `fk_tx_account_composite` puis les contraintes composites espaces **avant** de retirer les anciennes contraintes identifiées par leur nom catalogue, puis l'Étape 3 et la Section 6 vérifient qu'aucune FK non-`RESTRICT` ne subsiste.
- **Vérifications préflight (`000_preflight_readonly.sql`) selon l'état de la base** :
  - `PRE_PHASE1` (sans `document_counters`, `transfers` ni contraintes Phase 2) : tolère une contrainte `CASCADE` reconnue (`*_id_fk` ou `*_fkey`) en émettant un `RAISE NOTICE` informatif indiquant sa conversion prochaine en Phase 1 ; bloque toute contrainte manquante, ambiguë (>1), non validée, de structure divergente ou de `confdeltype` inattendu.
  - `POST_PHASE1` (`document_counters` et `transfers` présents, contraintes Phase 2 absentes) : **exige** le nom canonique Phase 1 (`<table>_<col>_<parent>_id_fk`) et `confdeltype = 'r'` (`ON DELETE RESTRICT`) sur les trois relations ; bloque immédiatement si `CASCADE` subsiste.
  - `POST_PHASE2` (contraintes Phase 2 présentes) : **exige** les contraintes composites finales `fk_tx_business_restrict`, `fk_fa_business_restrict` et `fk_fa_personal_restrict` sur `(col, user_id) -> (id, user_id)` avec `confdeltype = 'r'`.
  - **Cas spécifique `public.transactions.account_id` (tous états `PRE_PHASE1` / `POST_PHASE1` / `POST_PHASE2`)** : exige exactement 1 FK validée pointant vers `public.financial_accounts` avec `confdeltype = 'r'` (`ON DELETE RESTRICT` obligatoire dès `PRE_PHASE1`, rejet explicite de `CASCADE` et de toute autre action `ON DELETE`), sans dépendre du nom de contrainte, sur `(account_id) -> (id)` en `PRE_PHASE1`/`POST_PHASE1` et `(account_id, user_id, space_type, scope_id) -> (id, user_id, space_type, scope_id)` en `POST_PHASE2`.
- **Comportement attendu si contrainte absente ou divergente** : blocage immédiat avec message explicite dans `000_preflight_readonly.sql`, `001_phase1_foundation.sql` ou `002_phase2_backfill_and_constraints.sql` (aucun `DROP CONSTRAINT` à l'aveugle, aucune recréation automatique dans le préflight). Aucune suppression forcée d'espace n'est tolérée comme opération de nettoyage : les comptes et écritures historiques doivent être préservés.

---

## 4. Décision documentée concernant `ACT` (`spaces.router.ts`)

### Constat technique
Dans l'état actuel du backend (non modifié dans ce lot), `src/server/modules/spaces/spaces.router.ts` :
- génère `ACT-${codePrefix}` lors de `POST /api/spaces/business` (lignes 184-193), pouvant produire `ACT-0` ou `ACT-1` si `activityName` vaut `'0'` ou `'1'` ;
- génère `ACT-${Date.now().toString().slice(-4)}` lors de `POST /api/spaces/business/:businessId/activities` (lignes 262-265), pouvant produire `ACT-0000` toutes les 10 000 ms ou insérer un code saisi librement sans validation ni mapping `23505`/`23514` (HTTP 500).

Or `chk_activities_code_normalized_format` (Étape 7 de `001_phase1_foundation.sql`) rejette `^ACT-0+$`, `^ACT-[0-9]$` et les formats invalides.

### Décision retenue : maintenir la contrainte `ACT` stricte en Phase 1 + imposer une condition préalable de fenêtre couplée
Nous avons **rejeté** le relâchement de `chk_activities_code_normalized_format` en Phase 1 et retenu le **maintien de la contrainte stricte dès la Phase 1** assorti d'une **condition préalable de déploiement** :

- **Pourquoi ne pas relâcher la Phase 1 ?**
  1. Relâcher `chk_activities_code_normalized_format` autoriserait des écritures invalides (`ACT-0`, `ACT-1`, `ACT-0000`, chaînes non trimmées ou > 16 caractères) à entrer en base entre Phase 1 et Phase 2.
  2. Ces lignes corrompues bloqueraient ensuite le précontrôle delta `ACT` de Phase 2 (`002_phase2_backfill_and_constraints.sql`), ou imposeraient un renommage silencieux d'identifiants déjà visibles (contraire aux règles d'intégrité).
  3. Même sans `CHECK`, `uq_activities_business_space_code_norm` provoquerait quand même des HTTP 500 (`23505`) sur collision `Date.now().slice(-4)` tant que `spaces.router.ts` n'utilise pas `fn_allocate_document_reference` et `mapPostgresError()`.
- **Risques et conditions nécessaires** :
  - *Risque* : si l'ancien `spaces.router.ts` reçoit du trafic après exécution de `001_phase1_foundation.sql` et avant déploiement de A2.2b-2.3, les cas limites `ACT-0`, `ACT-1`, `ACT-0000` ou codes invalides renverront `23514` (HTTP 500 non mappé).
  - *Condition obligatoire* : **ne jamais exposer la Phase 1 au trafic ouvert de production avec l'ancien `spaces.router.ts`**. La Phase 1 doit être exécutée dans la même fenêtre de maintenance (avec écritures `/api/spaces/*` suspendues) immédiatement suivie du déploiement de **A2.2b-2.3** (remplacement des deux générateurs ad hoc par `fn_allocate_document_reference(dbUserId, 'BUSINESS', businessSpaceId, 'ACT', NULL)` sous `runAuthenticatedTransaction()`, validation préalable des codes personnalisés et mapping via `mapPostgresError()`), déjà validé au préalable sur environnement de staging.

---

## 5. Hors périmètre et étapes interdites à ce stade

- **Hors périmètre A2.2b-1** :
  - Documents commerciaux `DEV`, `FAC`, `AVO`, `PAY` (réservés à A2.2c).
  - `src/db/sql/001_financial_constraints_and_rls.sql` (brouillon obsolète utilisant `app.current_user_id` et bloquant la suppression des écritures `DRAFT`) : ne jamais l'exécuter ni le fusionner.
  - Le GUC `nkawari.auth_user_id` reste un garde-fou applicatif interne et non une barrière cryptographique autonome face à une session SQL directe sous `ai_studio_app_user`.
- **Interdictions immédiates** :
  - Ne pas exécuter ces scripts sur Cloud SQL ni sur aucune base réelle à ce stade.
  - La campagne de régression PostgreSQL 18.7 (`180007`) du Lot 0.3 (122/123 PASS) et la correction ciblée **Lot 0.3.1** (`B-NEG-12` sur `000_preflight_readonly.sql`) font l'objet d'une validation isolée dédiée avant toute autorisation d'exécution sur staging ou production.
  - Ne pas commencer A2.2b-2.3 ni modifier le backend, le frontend ou le schéma Drizzle sans validation explicite.
