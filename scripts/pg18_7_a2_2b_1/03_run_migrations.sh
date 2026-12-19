#!/usr/bin/env bash
# =============================================================================
# NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.3 (LOT A)
# FICHIER : scripts/pg18_7_a2_2b_1/03_run_migrations.sh
# OBJET   : Exécution séquentielle verrouillée (flock exclusif fd 9) des
#           9 étapes SQL dans l'ordre exact :
#           drizzle/0001 -> 000 -> 001 -> 000 -> 002 -> 000 -> 004 -> 005 -> 006
#           avec :
#           - verrou exclusif constant /root/nkawari_pg18_migrations.lock (0600 root) ;
#           - réconciliation stricte journal local / empreintes SHA-256 /
#             marqueur persistant nkawari_internal.campaign_migration_ledger /
#             postconditions SQL réelles ;
#           - refus absolu de rejeu automatique après état ambigu ;
#           - distinction TX_MIGRATION / INDEX_NON_TX / READONLY_PREFLIGHT.
# STATUT  : PROPOSITION NON EXÉCUTÉE (syntaxe vérifiée via bash -n uniquement)
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=00_lib_manifest.sh
. "${SCRIPT_DIR}/00_lib_manifest.sh"
# shellcheck source=03_lib_migration_guard.sh
. "${SCRIPT_DIR}/03_lib_migration_guard.sh"

# Chemins constants non modifiables par le manifeste ou l'environnement
readonly LOCK_FILE="/root/nkawari_pg18_migrations.lock"
readonly MANIFEST_FILE="/root/nkawari_pg18_campaign.manifest"
readonly REPO_ROOT="/app/applet"

RESUME_MODE="0"
if [[ "${1:-}" == "--resume" && "$#" -eq 1 ]]; then
  RESUME_MODE="1"
elif [[ "$#" -gt 0 ]]; then
  printf 'Usage: %s [--resume]\n' "$0" >&2
  exit 2
fi

ADMIN_PW=""
trap 'unset ADMIN_PW || true' EXIT

die() {
  printf 'ERREUR [migrations]: %s\n' "$1" >&2
  exit 1
}

[[ "$(id -u)" -eq 0 ]] || die "exécution root requise"
refuse_ambient_pg_env

# 1. Verrou exclusif réel AVANT toute lecture d'état ou appel PostgreSQL
acquire_exclusive_migration_lock "$LOCK_FILE" 0

load_manifest_strict "$MANIFEST_FILE" 0

PG_PORT="$(get_manifest_value "PG_PORT")"
PG_SYSID="$(get_manifest_value "PG_SYSID")"
PROV_TAG="$(get_manifest_value "PROV_TAG")"
TEST_DB_NAME="$(get_manifest_value "TEST_DB_NAME")"
ADMIN_ROLE="$(get_manifest_value "ADMIN_ROLE")"
ADMIN_PW_FILE="$(get_manifest_value "ADMIN_PW_FILE")"
MIGRATION_LOG_FILE="$(get_manifest_value "MIGRATION_LOG_FILE")"
STEPS_STATE_FILE="$(get_manifest_value "STEPS_STATE_FILE")"

[[ "$PG_PORT" == "5432" ]] || die "PG_PORT invalide"
[[ "$TEST_DB_NAME" =~ ^nkawari_pg18_test_[a-f0-9]{12}$ ]] || die "TEST_DB_NAME non jetable"
[[ -f "$ADMIN_PW_FILE" && ! -L "$ADMIN_PW_FILE" ]] || die "fichier mot de passe admin absent"
[[ "$(stat -c '%u:%g:%a:%h' "$ADMIN_PW_FILE")" == "0:0:600:1" ]] || die "droits invalides sur $ADMIN_PW_FILE"

ADMIN_PW="$(cat "$ADMIN_PW_FILE")"

# Vérification globale d'absence d'état INTENT orphelin ou AMBIGUOUS avant toute action
check_global_journal_clean "$STEPS_STATE_FILE" 0

psql_admin() {
  env -i PATH="/usr/lib/postgresql/18/bin:/usr/bin:/bin" \
    PGPASSWORD="$ADMIN_PW" \
    psql -h 127.0.0.1 -p "$PG_PORT" -U "$ADMIN_ROLE" -d "$TEST_DB_NAME" \
    -v ON_ERROR_STOP=1 "$@"
}

verify_target_identity() {
  local expected_label="$1"
  local info
  info="$(psql_admin -AtF '|' -c \
    "SELECT pg_catalog.current_setting('server_version_num'), (SELECT system_identifier::text FROM pg_catalog.pg_control_system()), pg_catalog.current_database(), COALESCE(pg_catalog.shobj_description(d.oid, 'pg_database'), '') FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database();")"

  local ver sysid db tag
  IFS='|' read -r ver sysid db tag <<< "$info"
  [[ "$ver" -ge 180007 && "$ver" -lt 190000 ]] \
    || die "[$expected_label] server_version_num hors [180007..189999]: $ver"
  [[ "$sysid" == "$PG_SYSID" ]] \
    || die "[$expected_label] system_identifier divergent ($sysid vs $PG_SYSID)"
  [[ "$db" == "$TEST_DB_NAME" ]] \
    || die "[$expected_label] base connectée divergente ($db vs $TEST_DB_NAME)"
  [[ "$tag" == "$PROV_TAG" ]] \
    || die "[$expected_label] étiquette de provenance divergente sur $db"
}

# Lit l'empreinte enregistrée dans le marqueur persistant DB (NONE si table ou ligne absente)
query_db_ledger_sha() {
  local step_id="$1"
  psql_admin -At -v step_id="$step_id" << 'EOF_QSHA'
SELECT CASE
  WHEN pg_catalog.to_regclass('nkawari_internal.campaign_migration_ledger') IS NULL THEN 'NONE'
  ELSE COALESCE((
    SELECT file_sha256
    FROM nkawari_internal.campaign_migration_ledger
    WHERE step_id = :'step_id'
  ), 'NONE')
END;
EOF_QSHA
}

# Enregistre le marqueur persistant côté PostgreSQL après vérification des postconditions.
# NOTE : les fichiers historiques 001/002/004/005/006 contiennent leur propre BEGIN/COMMIT
# et ne sont pas modifiés ici ; ce marqueur n'est donc PAS atomique avec la migration
# historique — la sonde probe_db_postcondition() sert de vérité structurelle indépendante.
record_db_ledger_marker() {
  local step_id="$1"
  local kind="$2"
  local sha256="$3"
  local summary="$4"
  psql_admin -v step_id="$step_id" -v kind="$kind" -v sha256="$sha256" -v summary="$summary" << 'EOF_MARK'
INSERT INTO nkawari_internal.campaign_migration_ledger (step_id, kind, file_sha256, postcondition_summary)
VALUES (:'step_id', :'kind', :'sha256', :'summary');
EOF_MARK
}

# Sonde objective de l'état SQL réel dans les catalogues PostgreSQL (lecture seule)
probe_db_postcondition() {
  local step_id="$1"
  case "$step_id" in
    STEP_1_DRIZZLE_0001)
      psql_admin -Atc "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_index ix ON ix.indexrelid=c.oid WHERE n.nspname='public' AND c.relname='uq_transactions_reversal_of_id' AND ix.indisunique AND ix.indisvalid) THEN 'APPLIED' WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='uq_transactions_reversal_of_id') THEN 'PARTIAL_OR_UNKNOWN' ELSE 'NOT_APPLIED' END;"
      ;;
    STEP_3_PHASE1_001)
      psql_admin -Atc "SELECT CASE WHEN pg_catalog.to_regclass('public.document_counters') IS NOT NULL AND pg_catalog.to_regclass('public.transfers') IS NOT NULL AND pg_catalog.to_regprocedure('public.fn_allocate_document_reference(integer, text, integer, text, timestamp with time zone)') IS NOT NULL AND pg_catalog.to_regprocedure('public.fn_create_transfer_atomic(integer, integer, integer, numeric, text, uuid, timestamp with time zone)') IS NOT NULL THEN 'APPLIED' WHEN pg_catalog.to_regclass('public.document_counters') IS NOT NULL OR pg_catalog.to_regclass('public.transfers') IS NOT NULL THEN 'PARTIAL_OR_UNKNOWN' ELSE 'NOT_APPLIED' END;"
      ;;
    STEP_5_PHASE2_002)
      psql_admin -Atc "SELECT CASE WHEN (SELECT COUNT(*) FROM pg_catalog.pg_constraint con JOIN pg_catalog.pg_class c ON c.oid=con.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='transactions' AND con.conname IN ('fk_tx_account_composite','fk_tx_transfer_composite','chk_transactions_reference_strict','chk_transactions_space_scope') AND con.convalidated)=4 THEN 'APPLIED' WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_constraint con JOIN pg_catalog.pg_class c ON c.oid=con.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='transactions' AND con.conname IN ('fk_tx_account_composite','fk_tx_transfer_composite','chk_transactions_reference_strict','chk_transactions_space_scope')) THEN 'PARTIAL_OR_UNKNOWN' ELSE 'NOT_APPLIED' END;"
      ;;
    STEP_7_IDEMP_004)
      psql_admin -Atc "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='fn_create_transfer_atomic' AND p.prosrc LIKE '%pg_advisory_xact_lock%') THEN 'APPLIED' ELSE 'NOT_APPLIED' END;"
      ;;
    STEP_8_ERRALIGN_005)
      psql_admin -Atc "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='fn_allocate_document_reference' AND p.prosrc LIKE '%chk_document_counters_last_value%') THEN 'APPLIED' ELSE 'NOT_APPLIED' END;"
      ;;
    STEP_9_COMPLOCK_006)
      psql_admin -Atc "SELECT CASE WHEN pg_catalog.to_regprocedure('public.fn_lock_transaction_for_compensation(integer, integer)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=pg_catalog.to_regprocedure('public.fn_lock_transaction_for_compensation(integer, integer)') AND p.prosecdef AND p.provolatile='v') THEN 'APPLIED' WHEN pg_catalog.to_regprocedure('public.fn_lock_transaction_for_compensation(integer, integer)') IS NOT NULL THEN 'PARTIAL_OR_UNKNOWN' ELSE 'NOT_APPLIED' END;"
      ;;
    STEP_2_PREFLIGHT_P0|STEP_4_PREFLIGHT_P1|STEP_6_PREFLIGHT_P2)
      printf 'NOT_APPLIED'
      ;;
    *)
      guard_die "$MIG_EXIT_AMBIGUOUS" "sonde de postcondition inconnue pour ${step_id}"
      ;;
  esac
}

run_step_guarded() {
  local step_id="$1"
  local kind="$2"
  local label="$3"
  local file="$4"

  [[ -f "$file" && ! -L "$file" ]] || die "fichier SQL introuvable ou symlink: $file"
  verify_target_identity "$step_id"

  local file_sha
  file_sha="$(sha256sum "$file" | awk '{print $1}')"

  local db_state db_ledger_sha
  db_state="$(probe_db_postcondition "$step_id")"
  db_ledger_sha="$(query_db_ledger_sha "$step_id")"

  set +e
  reconcile_step_before_run "$STEPS_STATE_FILE" "$step_id" "$kind" "$file_sha" "$db_state" "$db_ledger_sha" "$RESUME_MODE"
  local rec_rc=$?
  set -e

  if [[ "$rec_rc" -eq 10 ]]; then
    printf '=== [SKIP VERIFIED] %s (%s) ===\n' "$step_id" "$label" | tee -a "$MIGRATION_LOG_FILE"
    return 0
  elif [[ "$rec_rc" -ne 0 ]]; then
    exit "$rec_rc"
  fi

  # Phase 1 locale : persistance INTENT + fsync AVANT tout appel SQL
  append_state_entry "$STEPS_STATE_FILE" "$step_id" "$kind" "INTENT" "$file_sha" "before_psql"

  printf '=== [%s] %s | %s | %s | sha256=%s ===\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$step_id" "$kind" "$label" "$file_sha" \
    | tee -a "$MIGRATION_LOG_FILE"

  psql_admin -f "$file" 2>&1 | tee -a "$MIGRATION_LOG_FILE"

  # Vérification postcondition réelle + marqueur DB + clôture locale fsyncée
  if [[ "$kind" == "READONLY_PREFLIGHT" ]]; then
    record_db_ledger_marker "$step_id" "$kind" "$file_sha" "preflight_exit_0"
    append_state_entry "$STEPS_STATE_FILE" "$step_id" "$kind" "PREFLIGHT_PASS" "$file_sha" "preflight_exit_0"
  else
    local post_state
    post_state="$(probe_db_postcondition "$step_id")"
    if [[ "$post_state" != "APPLIED" ]]; then
      append_state_entry "$STEPS_STATE_FILE" "$step_id" "$kind" "AMBIGUOUS" "$file_sha" "post_state_${post_state}"
      guard_die "$MIG_EXIT_AMBIGUOUS" "[${step_id}] postcondition après SQL non conforme (${post_state}) — réconciliation requise"
    fi
    record_db_ledger_marker "$step_id" "$kind" "$file_sha" "postcondition_applied"
    append_state_entry "$STEPS_STATE_FILE" "$step_id" "$kind" "COMMITTED" "$file_sha" "postcondition_applied"
  fi
}

# Initialisation idempotente de la table de marqueurs (propriétaire ai_studio_admin, 0 accès app)
verify_target_identity "INIT_LEDGER_TABLE"
psql_admin -f "${SCRIPT_DIR}/TEST_ONLY_MIGRATION_LEDGER_INIT.sql" 2>&1 | tee -a "$MIGRATION_LOG_FILE"

# Pré-contrôle doublons reversal_of_id avant drizzle/0001
if [[ "$RESUME_MODE" == "0" ]]; then
  DUP_COUNT="$(psql_admin -Atc \
    "SELECT COUNT(*) FROM (SELECT reversal_of_id FROM public.transactions WHERE reversal_of_id IS NOT NULL GROUP BY reversal_of_id HAVING COUNT(*) > 1) d;")"
  [[ "$DUP_COUNT" == "0" ]] || die "$DUP_COUNT doublons reversal_of_id détectés"
fi

# Ordre strict en 9 étapes (chaque étape passe par flock + INTENT + sonde + marqueur DB + COMMITTED)
run_step_guarded "STEP_1_DRIZZLE_0001" "INDEX_NON_TX"       "1/9 drizzle/0001 (uq_transactions_reversal_of_id)" "${REPO_ROOT}/drizzle/0001_uq_transactions_reversal_of_id.sql"
run_step_guarded "STEP_2_PREFLIGHT_P0" "READONLY_PREFLIGHT" "2/9 000 preflight PRE_PHASE1"                     "${REPO_ROOT}/src/db/sql/a2_2b_1/000_preflight_readonly.sql"
run_step_guarded "STEP_3_PHASE1_001"   "TX_MIGRATION"       "3/9 001 phase1 foundation"                        "${REPO_ROOT}/src/db/sql/a2_2b_1/001_phase1_foundation.sql"
run_step_guarded "STEP_4_PREFLIGHT_P1" "READONLY_PREFLIGHT" "4/9 000 preflight POST_PHASE1"                    "${REPO_ROOT}/src/db/sql/a2_2b_1/000_preflight_readonly.sql"
run_step_guarded "STEP_5_PHASE2_002"   "TX_MIGRATION"       "5/9 002 phase2 backfill & constraints"            "${REPO_ROOT}/src/db/sql/a2_2b_1/002_phase2_backfill_and_constraints.sql"
run_step_guarded "STEP_6_PREFLIGHT_P2" "READONLY_PREFLIGHT" "6/9 000 preflight POST_PHASE2"                    "${REPO_ROOT}/src/db/sql/a2_2b_1/000_preflight_readonly.sql"
run_step_guarded "STEP_7_IDEMP_004"    "TX_MIGRATION"       "7/9 004 transfer idempotency"                     "${REPO_ROOT}/src/db/sql/a2_2b_1/004_transfer_idempotency.sql"
run_step_guarded "STEP_8_ERRALIGN_005" "TX_MIGRATION"       "8/9 005 transfer error codes alignment"           "${REPO_ROOT}/src/db/sql/a2_2b_1/005_transfer_error_codes_alignment.sql"
run_step_guarded "STEP_9_COMPLOCK_006" "TX_MIGRATION"       "9/9 006 compensation lock SECURITY DEFINER"       "${REPO_ROOT}/src/db/sql/a2_2b_1/006_compensation_lock_security_definer.sql"

# Audit final post-006 : zéro UPDATE/DELETE/TRUNCATE sur public.transactions
verify_target_identity "POST_ALL_AUDIT"
psql_admin << 'EOF_FINAL_AUDIT'
DO $$
BEGIN
  IF pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE')
     OR pg_catalog.has_any_column_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'DELETE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'Audit post-006 : privilège interdit détecté sur public.transactions';
  END IF;
END $$;
EOF_FINAL_AUDIT

printf 'MIGRATIONS 9/9 OK — lock=%s state=%s log=%s\n' "$LOCK_FILE" "$STEPS_STATE_FILE" "$MIGRATION_LOG_FILE"
