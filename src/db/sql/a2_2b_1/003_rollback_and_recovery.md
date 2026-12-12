# Nka Wari — A2.2b-1 : Procédure de sauvegarde, arrêt et restauration (`003_rollback_and_recovery.md`)

Ce document encadre la sauvegarde préalable, les conditions d'arrêt, le rollback transactionnel et la restauration post-commit pour les migrations **`001_phase1_foundation.sql`** et **`002_phase2_backfill_and_constraints.sql`** sous **PostgreSQL 18.7**.

---

## 1. Distinction fondamentale : rollback transactionnel vs restauration post-commit

| Situation | Mécanisme applicable | Comportement et intégrité |
| :--- | :--- | :--- |
| **Échec pendant l'exécution de `001_phase1_foundation.sql` ou `002_phase2_backfill_and_constraints.sql`** (avant `COMMIT`) | **Rollback transactionnel automatique (`BEGIN; ... COMMIT;`)** | PostgreSQL annule intégralement tous les DDL et DML de la transaction (tables, colonnes, contraintes, index, triggers, fonctions, backfills). **Zéro objet résiduel, zéro donnée modifiée** (validé sur PG 18.7 dans le scénario `SIM-ROLLBACK`). |
| **Incident découvert APRÈS `COMMIT`** (en staging ou en production) | **Restauration depuis snapshot / sauvegarde vérifiée (ou PITR)** | Un script SQL « down-migration » (`DROP TABLE` / `DROP COLUMN`) ne doit **jamais** être exécuté après réouverture du trafic : il détruirait les références `NW`/`TRF`/`ACT` déjà émises et lèverait les protections `ON DELETE RESTRICT` sans garantir l'état initial. La référence de repli est la **restauration sur sauvegarde préalable**. |

---

## 2. Procédure obligatoire de sauvegarde avant migration

Aucune exécution de `001_phase1_foundation.sql` ou `002_phase2_backfill_and_constraints.sql` sur une base réelle (staging ou production) ne doit être lancée sans sauvegarde préalable vérifiée.

### Étape 1 — Précontrôle en lecture seule
Exécuter d'abord `000_preflight_readonly.sql` sous `BEGIN READ ONLY; ... ROLLBACK;` pour vérifier qu'aucune anomalie historique (`occurred_at IS NULL`, `space_type IS NULL`, collisions `ACT`, capacité > `999999`) ne bloquera la migration.

### Étape 2 — Gel applicatif (fenêtre contrôlée)
- Pour **Phase 1** : maintenir un gel court des écritures sur `/api/spaces/*` (et idéalement de toute écriture) si A2.2b-2.3 est déployé dans la même fenêtre.
- Pour **Phase 2** : **gel obligatoire complet des écritures applicatives** (Express / jobs) pendant toute la fenêtre atomique `002_phase2_backfill_and_constraints.sql`.

### Étape 3 — Création et vérification du snapshot / dump
1. **Snapshot Cloud SQL** : créer une sauvegarde à la demande (*On-demand backup*) avec libellé daté (ex. `pre-a2-2b-1-phase1-YYYYMMDD-HHMM` ou `pre-a2-2b-1-phase2-YYYYMMDD-HHMM`) et attendre le statut `SUCCESSFUL`. Vérifier que le **PITR** (*Point-In-Time Recovery*) est actif et noter l'horodatage UTC exact avant migration.
2. **Export logique complémentaire (`pg_dump` PG 18)** sur l'instance cible avant migration :
   ```bash
   pg_dump --format=custom --no-owner --no-acl \
     -h <SQL_HOST> -U ai_studio_admin -d <SQL_DB_NAME> \
     -f nka_wari_pre_a2_2b_1_<phase>_$(date -u +%Y%m%dT%H%M%SZ).dump
   ```
3. Vérifier l'intégrité du fichier dump avant de continuer :
   ```bash
   pg_restore --list nka_wari_pre_a2_2b_1_<phase>_*.dump | head -n 30
   ```

---

## 3. Conditions d'arrêt immédiat (NO-GO / ABORT)

Interrompre immédiatement la procédure (ne pas forcer, ne pas contourner par SQL manuel non revu) dans les cas suivants :

1. **`000_preflight_readonly.sql` échoue** (quel que soit le motif : version PostgreSQL hors `[18.7..18.x]`, état de migration partiel/incohérent, index `uq_transactions_reversal_of_id` absent/invalide/non-partiel, FK `user_id`, FK espaces dans l'ordre `transactions.business_space_id` / `financial_accounts.business_space_id` / `financial_accounts.personal_space_id` ou FK `transactions.account_id` absente/ambiguë/non validée/divergente à la vérification `SMALLINT[]`, `user_id` ou FK espaces conservant `CASCADE` en `POST_PHASE1`/`POST_PHASE2`, `transactions.account_id` non-`RESTRICT` dont `ON DELETE CASCADE` dès `PRE_PHASE1`, index cible divergent, `occurred_at IS NULL`, année UTC hors `[2000..9999]`, `space_type IS NULL`, collision `ACT`, transfert à 1 ou >2 jambes, rôle `ai_studio_app_user` trop privilégié, artefact `001_financial_constraints_and_rls.sql` présent).
   - *Action* : corriger explicitement le prérequis ou analyser la divergence structurelle avant toute reprise ; ne jamais inventer de date `occurred_at`, ne jamais forcer une suppression de contrainte non identifiée, ne jamais contourner `ON DELETE RESTRICT` par une suppression forcée d'espace ni modifier silencieusement une référence historique.
2. **`001_phase1_foundation.sql` échoue pendant l'exécution** :
   - Le `BEGIN; ... COMMIT;` annule automatiquement toute la transaction (y compris la conversion `ON DELETE RESTRICT` des 4 FK `user_id` et des 3 FK espaces en ordre enfant -> parent).
   - *Action* : confirmer qu'aucun objet Phase 1 partiel n'existe (`\dt public.document_counters`, `\dt public.transfers`), analyser l'erreur exacte (ex. contrainte FK absente, ambiguë ou divergente bloquée à l'Étape 1.0 ou 4b) et ne pas réessayer sans correction.
3. **`002_phase2_backfill_and_constraints.sql` échoue pendant l'exécution** :
   - Le `BEGIN; ... COMMIT;` annule automatiquement la Phase 2 (la base reste exactement en état Phase 1 avec les 4 FK `user_id`, les 3 FK espaces et `transactions.account_id` toujours protégées en `ON DELETE RESTRICT`, car `fk_tx_account_composite` et les FK composites espaces sont ajoutées avant suppression des anciennes FK identifiées).
   - *Action* : maintenir le gel d'écriture ou restaurer la version backend compatible Phase 1 si nécessaire ; ne jamais supprimer manuellement les contraintes pour contourner un rejet de `Bloc C`, des précontrôles FK `SMALLINT[]`, de l'Étape 3 (`transactions.account_id` ou espaces) ou de `fn_verify_transfer_two_legs()`.
4. **Erreurs applicatives `23502`, `23514`, `42501` ou `500` après bascule** :
   - *Action* : rebasculer immédiatement vers la fenêtre de repli (Section 4). Vérifier également que le backend transmet bien `nkawari.auth_user_id` dans la transaction (`runAuthenticatedTransaction()`), requis notamment par le garde-fou applicatif de `fn_create_transfer_atomic()` et de `fn_verify_transfer_two_legs()` (`SECURITY DEFINER` sous `ai_studio_admin`, `EXECUTE` révoqué pour `ai_studio_app_user`). Un rejet `23503` lors d'une tentative de suppression d'un espace possédant des comptes ou écritures traduit le fonctionnement nominal de `ON DELETE RESTRICT` : **ne jamais forcer la suppression de l'espace ni lever `RESTRICT` pour supprimer l'historique**.

---

## 4. Procédure de restauration post-commit

### Cas A — Repli d'une bascule Phase 2 (`002_phase2_backfill_and_constraints.sql` déjà commitée)
1. **Couper immédiatement le trafic applicatif** (Express / API) pour empêcher toute écriture partielle supplémentaire.
2. **Restaurer la base** vers le snapshot Cloud SQL `pre-a2-2b-1-phase2-...` (ou par PITR juste avant le timestamp de début de `002_phase2_backfill_and_constraints.sql`, ou via `pg_restore` dans une base propre selon le runbook infrastructure).
3. **Redéployer / conserver la version backend exactement alignée avec l'état restauré** :
   - Si retour à l'état pré-Phase 2 avec A2.2b-2.3 déjà actif en Phase 1 : vérifier la compatibilité Phase 1 de la release backend.
   - Si retour complet pré-Phase 1 : redéployer le backend pré-A2.2b-2.3 (A2.2b-2.2).
4. **Exécuter les contrôles de fumée en lecture seule** (`/api/health`, `GET /api/spaces/overview`, `GET /api/ledger/transactions`) avant réouverture du trafic.

### Cas B — Repli d'urgence de Phase 1 (uniquement si zéro trafic utilisateur post-commit)
Si `001_phase1_foundation.sql` vient d'être commitée dans une fenêtre fermée sans aucune nouvelle transaction/activité créée depuis le commit, la restauration de référence reste le **snapshot / PITR `pre-a2-2b-1-phase1-...`**.

Un démontage SQL manuel ne doit être envisagé **qu'en environnement de test / staging jetable** ; il impose dans cet ordre exact :
1. Rétablir `public.activities.code` depuis `nkawari_internal.activities_code_archive.raw_code_before` (sans supprimer aucune donnée historique financière ni forcer de suppression d'espace ; conserver les FK `ON DELETE RESTRICT` sur `user_id` et sur `financial_accounts.personal_space_id`, `financial_accounts.business_space_id` et `transactions.business_space_id` sauf restauration intégrale du snapshot préalable).
2. Supprimer les triggers, fonctions (`fn_create_transfer_atomic`, `fn_protect_transfers_direct_write`, `fn_protect_document_counters`, `fn_allocate_document_reference`), contraintes/index Phase 1, tables (`public.transfers`, `public.document_counters`, `nkawari_internal.activities_code_archive`), schéma `nkawari_internal` et colonnes de transition.
3. En production, **préférer systématiquement la restauration par snapshot / PITR** pour éviter toute dérive manuelle ; ne jamais désactiver `ON DELETE RESTRICT` ni supprimer manuellement des espaces liés à des comptes ou écritures historiques comme opération de nettoyage.

---

## 5. Limites et conséquences d'une restauration

- **Perte potentielle des écritures post-snapshot (RPO)** : toute transaction, transfert ou activité validée **après** la prise du snapshot (ou après le point PITR ciblé) et **avant** l'incident sera perdue lors d'une restauration complète par snapshot. C'est pourquoi la Phase 2 doit impérativement être exécutée **sous gel complet des écritures** avec tests de validation immédiats avant réouverture.
- **Cohérence des références déjà communiquées** : si des références `NW-YYYY-NNNNNN`, `TRF-YYYY-NNNNNN` ou `ACT-NN` ont été émises et exposées à des utilisateurs avant un rollback complet par snapshot, un rejouement ultérieur ne garantit pas la réattribution du même numéro à une opération différente.
- **Indisponibilité pendant la restauration** : la restauration d'une instance Cloud SQL ou d'un `pg_restore` entraîne une fenêtre d'indisponibilité applicative le temps de la bascule et de la vérification des compteurs et soldes.
- **Privilèges et propriété en cas de restauration ou rejeu (`SECURITY DEFINER`)** : lors de toute restauration via `pg_restore` ou réexécution en environnement cible, vérifier impérativement que `fn_allocate_document_reference()`, `fn_create_transfer_atomic()` et `fn_verify_transfer_two_legs()` appartiennent bien à `ai_studio_admin`, conservent `SET search_path = pg_catalog, pg_temp`, que `fn_verify_transfer_two_legs()` reste révoquée pour `PUBLIC` et `ai_studio_app_user`, et que `ai_studio_app_user` ne détient que `SELECT` sur `public.transfers` et `public.document_counters`.
- **Condition préalable avant exécution réelle** : le Lot 0.3 doit encore faire l'objet d'une **campagne de validation isolée complète PostgreSQL 18.7** (en complément des tests unitaires et d'intégration ciblés déjà exécutés) avant toute migration sur staging ou production.
- **Hors périmètre** : `src/db/sql/001_financial_constraints_and_rls.sql` reste obsolète et ne doit jamais être utilisé comme script de secours ou de restauration.
