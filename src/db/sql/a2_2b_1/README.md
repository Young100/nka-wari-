# Nka Wari — Scripts SQL officiels A2.2b-1 (`src/db/sql/a2_2b_1/`)

Ce répertoire contient les scripts SQL officiels, autonomes et versionnés du lot **A2.2b-1** pour **PostgreSQL 18.7** (références financières `NW`, transferts mono-devise `TRF` Modèle A et activités `ACT`, intégrité référentielle et triggers différés).

> **STATUT ACTUEL : CONSOLIDÉ POUR AUDIT STATIQUE — NON EXÉCUTÉ**
> Aucun script de ce répertoire n'est exécuté automatiquement par `npm run build`, `npm run dev` ou `npm start`, et aucune migration ne doit être appliquée sans validation préalable sur base de test isolée et autorisation explicite.

---

## 1. Inventaire et rôle des fichiers

| Ordre | Fichier | Rôle exact | Exécution / État |
| :---: | :--- | :--- | :--- |
| **0** | `000_preflight_readonly.sql` | Précontrôles exclusivement en lecture seule (`BEGIN READ ONLY; ... ROLLBACK;`). Vérifie version PG >= 18, rôles, absence d'artefacts obsolètes, NULL structurels, `occurred_at` fini/UTC `[2000..9999]`, codes `ACT`, transferts bilatéraux et capacités `<= 999999`. Compatible base pré-Phase 1 et post-Phase 1. | Exécutable à tout moment sans modifier la base. |
| **1** | `001_phase1_foundation.sql` | **Phase 1** (sous `ai_studio_admin`) : précontrôles bloquants, sécurisation des schémas (`public` + `nkawari_internal`), colonnes de transition nullable, clés uniques composites, tables `document_counters`, `transfers` et archive `ACT`, précontrôle `Bloc 2` pré-backfill `NW`, backfills initiaux `ACT`/`NW`/`TRF`/compteurs, contraintes transitoires, `fn_allocate_document_reference()`, `fn_create_transfer_atomic()` et privilèges minimaux `ai_studio_app_user`. | **NE PAS EXÉCUTER** sans snapshot préalable et respect de la condition `ACT` ci-dessous. |
| **2** | `002_phase2_backfill_and_constraints.sql` | **Phase 2** (sous `ai_studio_admin`) : précontrôles delta (`Bloc C`), backfills delta `NW`/`TRF`/`ACT`, passage `NOT NULL` (`scope_id`, `reference_code`, `occurred_at`), `CHECK` stricts protégés par `CASE`, clés étrangères composites `ON DELETE RESTRICT`, blocage des mutations directes sur `transfers` et jambes `TRANSFER`, trigger différé `fn_verify_transfer_two_legs()` et `ANALYZE`. | **INTERDIT** avant déploiement et validation complète de **A2.2b-2.3**. |
| **—** | `003_rollback_and_recovery.md` | Procédure de sauvegarde (`pg_dump` / snapshot Cloud SQL / PITR), conditions d'arrêt, distinction rollback transactionnel vs restauration post-commit, limites et RPO. | Document opérationnel de référence. |
| **—** | `README.md` | Présent guide : ordre d'exécution, prérequis, compatibilité PG 18.7, décision `ACT`, étapes interdites. | Documentation de référence. |

---

## 2. Ordre d'exécution et dépendances strictes

L'enchaînement obligatoire des opérations (une fois autorisé) est le suivant :

1. **Prérequis existants** :
   - `drizzle/0001_uq_transactions_reversal_of_id.sql` (index unique partiel `uq_transactions_reversal_of_id` et 0 doublon sur `reversal_of_id`).
   - Socle applicatif **A2.2b-2.2** déjà en place (`src/db/index.ts` avec `runAuthenticatedTransaction()`, `src/db/schema.ts`, `src/db/pg-errors.ts`).
   - Rôles PostgreSQL `ai_studio_admin` (propriétaire des objets) et `ai_studio_app_user` (rôle applicatif sans `SUPERUSER`, sans appartenance à `ai_studio_admin` et sans `pg_write_all_data`).
2. **Contrôle lecture seule** : exécuter `000_preflight_readonly.sql`. En cas d'erreur, corriger les données historiques explicitement sans reconstruction automatique.
3. **Sauvegarde Phase 1** : snapshot Cloud SQL + `pg_dump` vérifié (voir `003_rollback_and_recovery.md`).
4. **Exécution `001_phase1_foundation.sql`** (en tant que `ai_studio_admin`).
   - *Attention* : respecter la condition préalable `ACT` documentée en Section 4.
5. **Implémentation et déploiement de A2.2b-2.3** (backend `spaces.router.ts`, `ledger.service.ts`, `ledger.router.ts`, adaptation `ledger.security.test.ts`), validé sur base de test avec Phase 1 + Phase 2 actives.
6. **Gel complet des écritures + Sauvegarde Phase 2** : snapshot Cloud SQL + `pg_dump` vérifié.
7. **Exécution `002_phase2_backfill_and_constraints.sql`** (en tant que `ai_studio_admin`), puis vérification fumée avant réouverture du trafic.

---

## 3. Compatibilité PostgreSQL 18.7 intégrée

Les trois correctifs issus de la campagne de tests isolée sur **PostgreSQL 18.7 (51/51 tests)** sont intégrés dans ces scripts :

1. **`pg_catalog.substring(expression, start, length)`** : remplacement intégral des appels invalides `pg_catalog.substring(... FROM ... FOR ...)` par la syntaxe à virgules compatible `pg_catalog` (précontrôles, backfills, `CHECK`, `fn_verify_transfer_two_legs()`).
2. **Détection dynamique de `transactions.reference_code`** : dans `000_preflight_readonly.sql` et à l'Étape 1 de `001_phase1_foundation.sql`, interrogation préalable via `pg_catalog.pg_attribute` / `pg_catalog.pg_class` / `pg_catalog.pg_namespace` et exécution dynamique par `EXECUTE` lorsque la colonne existe déjà, évitant toute erreur `42703` sur une base pré-Phase 1.
3. **Parenthésage PL/pgSQL `IF (CASE ... END) THEN`** : appliqué dans `fn_verify_transfer_two_legs()` (`002_phase2_backfill_and_constraints.sql`) pour éliminer le conflit grammatical avec `CASE ... END CASE` sous PostgreSQL 18.7 (`42601`).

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
  - Ne pas appliquer Phase 1 ou Phase 2 avant validation statique indépendante et campagne sur base temporaire isolée depuis ces fichiers `.sql`.
  - Ne pas commencer A2.2b-2.3 ni modifier le backend, le frontend ou le schéma Drizzle sans validation explicite.
