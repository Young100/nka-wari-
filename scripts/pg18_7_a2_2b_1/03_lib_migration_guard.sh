#!/usr/bin/env bash
# =============================================================================
# NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.3 (LOT A)
# FICHIER : scripts/pg18_7_a2_2b_1/03_lib_migration_guard.sh
# OBJET   : Bibliothèque de verrouillage exclusif réel (flock fd 9) et de
#           réconciliation état local / postconditions SQL / marqueur persistant.
#
# AVERTISSEMENT DE TRANSPARENCE :
#   Le fichier d'état local (STEPS_STATE_FILE) et la transaction PostgreSQL ne
#   sont PAS atomiques ensemble. Ce module rend cette frontière explicite :
#   - Il pose INTENT (+ fsync) AVANT toute exécution SQL.
#   - Il vérifie les postconditions SQL réelles et le marqueur DB APRÈS SQL.
#   - Il refuse automatiquement toute reprise après interruption brutale,
#     divergence journal/SQL, empreinte SQL modifiée ou état partiel/ambigu.
#   - Il ne rejoue JAMAIS automatiquement une migration à l'état incertain.
#
# STATUT  : PROPOSITION NON EXÉCUTÉE (testée hors ligne via fixtures /tmp)
# =============================================================================

# Codes de sortie explicites et auditables
readonly MIG_EXIT_LOCK_HELD=73
readonly MIG_EXIT_AMBIGUOUS=74
readonly MIG_EXIT_HASH_MISMATCH=75
readonly MIG_EXIT_ALREADY_APPLIED=76
readonly MIG_EXIT_LOCK_META=77

MIG_LOCK_FD=9
MIG_LOCK_PATH=""
MIG_LOCK_DEV=""
MIG_LOCK_INO=""

guard_die() {
  local code="$1"
  local msg="$2"
  printf 'ERREUR [migration-guard/%d]: %s\n' "$code" "$msg" >&2
  exit "$code"
}

guard_fsync_file() {
  local target="$1"
  python3 - "$target" << 'EOF_FSYNC'
import os, sys
p = sys.argv[1]
fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
try:
    os.fsync(fd)
finally:
    os.close(fd)
d = os.open(os.path.dirname(os.path.abspath(p)), os.O_RDONLY | os.O_DIRECTORY | getattr(os, "O_NOFOLLOW", 0))
try:
    os.fsync(d)
finally:
    os.close(d)
EOF_FSYNC
}

# Acquiert un verrou exclusif non bloquant via flock sur un chemin constant.
# Vérifie propriétaire, permissions 0600, absence de symlink, nlink=1 et inode stable.
# Le verrou reste détenu sur fd 9 pendant toute la durée du processus et n'est
# jamais unlinké (évite le split-brain flock).
acquire_exclusive_migration_lock() {
  local lock_path="$1"
  local req_uid="${2:-0}"

  [[ -n "$lock_path" && "$lock_path" == /* ]] || guard_die "$MIG_EXIT_LOCK_META" "chemin verrou invalide"
  [[ "$(id -u)" -eq "$req_uid" ]] || guard_die "$MIG_EXIT_LOCK_META" "UID inattendu pour verrou (requis=$req_uid)"

  # Création atomique exclusive si absent (jamais via symlink)
  if [[ ! -e "$lock_path" && ! -L "$lock_path" ]]; then
    local old_umask
    old_umask="$(umask)"
    umask 077
    ( set -C; : > "$lock_path" ) 2>/dev/null || true
    umask "$old_umask"
  fi

  [[ -f "$lock_path" && ! -L "$lock_path" ]] || guard_die "$MIG_EXIT_LOCK_META" "verrou absent, non régulier ou lien symbolique: $lock_path"
  local real_lock
  real_lock="$(realpath -e "$lock_path")"
  [[ "$real_lock" == "$lock_path" ]] || guard_die "$MIG_EXIT_LOCK_META" "chemin canonique verrou divergent: $real_lock"

  if [[ "$req_uid" -eq 0 ]]; then
    chown root:root "$lock_path"
  fi
  chmod 0600 "$lock_path"

  local meta
  meta="$(stat -c '%u:%g:%a:%h' "$lock_path")"
  [[ "$meta" == "${req_uid}:${req_uid}:600:1" ]] \
    || guard_die "$MIG_EXIT_LOCK_META" "métadonnées verrou refusées ($meta ; attendu ${req_uid}:${req_uid}:600:1)"

  local pre_dev pre_ino
  pre_dev="$(stat -c '%d' "$lock_path")"
  pre_ino="$(stat -c '%i' "$lock_path")"

  # Ouverture du descripteur 9 persistant (sans troncature avant acquisition du verrou)
  eval "exec ${MIG_LOCK_FD}<>\"${lock_path}\""

  # Acquisition exclusive non bloquante (refuse immédiatement tout concurrent)
  if ! flock -n "$MIG_LOCK_FD"; then
    guard_die "$MIG_EXIT_LOCK_HELD" "verrou de campagne déjà détenu par un autre processus (${lock_path})"
  fi

  # Vérification post-verrou contre substitution (TOCTOU) entre stat et flock
  local post_meta
  post_meta="$(stat -c '%d:%i:%u:%g:%a:%h' "$lock_path")"
  local fd_meta
  fd_meta="$(stat -L -c '%d:%i:%u:%g:%a:%h' "/proc/self/fd/${MIG_LOCK_FD}")"
  [[ "$post_meta" == "${pre_dev}:${pre_ino}:${req_uid}:${req_uid}:600:1" && "$fd_meta" == "$post_meta" ]] \
    || guard_die "$MIG_EXIT_LOCK_META" "substitution détectée sur le fichier de verrou ($fd_meta vs $post_meta)"

  MIG_LOCK_PATH="$lock_path"
  MIG_LOCK_DEV="$pre_dev"
  MIG_LOCK_INO="$pre_ino"

  # Renseignement purement informatif du détenteur (jamais utilisé comme preuve d'exclusion)
  printf 'pid=%s|started_utc=%s\n' "$$" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" >&"${MIG_LOCK_FD}"
  guard_fsync_file "$lock_path"
}

# Vérifie l'intégrité du fichier d'état local et rejette toute ligne malformée.
validate_state_file_strict() {
  local state_file="$1"
  local req_uid="${2:-0}"

  [[ -f "$state_file" && ! -L "$state_file" ]] \
    || guard_die "$MIG_EXIT_LOCK_META" "fichier d'état absent ou symlink: $state_file"
  local meta
  meta="$(stat -c '%u:%g:%a:%h' "$state_file")"
  [[ "$meta" == "${req_uid}:${req_uid}:600:1" ]] \
    || guard_die "$MIG_EXIT_LOCK_META" "métadonnées fichier d'état refusées ($meta)"

  local line lineno=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    lineno=$((lineno + 1))
    [[ -n "$line" ]] || guard_die "$MIG_EXIT_AMBIGUOUS" "ligne vide dans $state_file (ligne $lineno)"
    if [[ ! "$line" =~ ^([A-Z0-9_]+)\|(TX_MIGRATION|READONLY_PREFLIGHT|INDEX_NON_TX)\|(INTENT|COMMITTED|PREFLIGHT_PASS|AMBIGUOUS)\|([0-9a-f]{64})\|([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)\|([^|]+)$ ]]; then
      guard_die "$MIG_EXIT_AMBIGUOUS" "format invalide dans $state_file (ligne $lineno)"
    fi
  done < "$state_file"
}

# Écrit une entrée dans le journal d'état local avec fsync immédiat (nécessite le verrou flock actif).
append_state_entry() {
  local state_file="$1"
  local step_id="$2"
  local kind="$3"
  local status="$4"
  local sha256="$5"
  local detail="$6"

  [[ -n "$MIG_LOCK_INO" ]] || guard_die "$MIG_EXIT_LOCK_META" "append_state_entry appelé sans verrou flock actif"
  local ts
  ts="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf '%s|%s|%s|%s|%s|%s\n' "$step_id" "$kind" "$status" "$sha256" "$ts" "$detail" >> "$state_file"
  guard_fsync_file "$state_file"
}

# Retourne le dernier statut et le dernier SHA-256 observés pour une étape donnée,
# et vérifie qu'aucune ligne INTENT orpheline ni AMBIGUOUS ne subsiste dans tout le journal.
check_global_journal_clean() {
  local state_file="$1"
  local req_uid="${2:-0}"
  validate_state_file_strict "$state_file" "$req_uid"

  local -A last_status=()
  local -A last_sha=()
  local line step kind st sha ts detail

  while IFS='|' read -r step kind st sha ts detail; do
    if [[ "$st" == "AMBIGUOUS" ]]; then
      guard_die "$MIG_EXIT_AMBIGUOUS" "état AMBIGUOUS enregistré pour ${step} — réconciliation manuelle obligatoire avant toute reprise"
    fi
    if [[ -n "${last_sha[$step]+x}" && "${last_sha[$step]}" != "$sha" ]]; then
      guard_die "$MIG_EXIT_HASH_MISMATCH" "empreinte SHA-256 divergente dans le journal pour ${step}"
    fi
    last_status["$step"]="$st"
    last_sha["$step"]="$sha"
  done < "$state_file"

  for step in "${!last_status[@]}"; do
    if [[ "${last_status[$step]}" == "INTENT" ]]; then
      guard_die "$MIG_EXIT_AMBIGUOUS" "interruption brutale détectée (INTENT non clôturé pour ${step}) — réconciliation manuelle obligatoire"
    fi
  done
}

# Réconcilie (journal local, empreinte SQL, marqueur DB, postcondition réelle DB) AVANT d'exécuter une étape.
# Retourne 0 => exécution autorisée (RUN)
# Retourne 10 => étape déjà prouvée COMMITTED/PREFLIGHT_PASS (SKIP autorisé uniquement si resume_mode=1)
# Quitte non-zéro => état ambigu, empreinte modifiée ou double exécution refusée.
reconcile_step_before_run() {
  local state_file="$1"
  local step_id="$2"
  local kind="$3"
  local file_sha="$4"
  local db_state="$5"      # NOT_APPLIED | APPLIED | PARTIAL_OR_UNKNOWN
  local db_ledger_sha="$6" # NONE | <64-hex>
  local resume_mode="$7"   # 0 | 1

  # 1. Contrôle empreinte DB (marqueur persistant)
  if [[ "$db_ledger_sha" != "NONE" && "$db_ledger_sha" != "$file_sha" ]]; then
    guard_die "$MIG_EXIT_HASH_MISMATCH" "[${step_id}] empreinte SQL locale (${file_sha}) != marqueur DB (${db_ledger_sha})"
  fi

  # 2. Lecture du dernier état local pour step_id
  local journal_status="NONE"
  local journal_sha="NONE"
  local line step k st sha ts detail
  while IFS='|' read -r step k st sha ts detail; do
    if [[ "$step" == "$step_id" ]]; then
      if [[ "$journal_sha" != "NONE" && "$journal_sha" != "$sha" ]]; then
        guard_die "$MIG_EXIT_HASH_MISMATCH" "[${step_id}] historique journal incohérent sur SHA-256"
      fi
      journal_status="$st"
      journal_sha="$sha"
    fi
  done < "$state_file"

  if [[ "$journal_sha" != "NONE" && "$journal_sha" != "$file_sha" ]]; then
    guard_die "$MIG_EXIT_HASH_MISMATCH" "[${step_id}] fichier SQL modifié depuis son dernier enregistrement (${file_sha} != ${journal_sha})"
  fi

  # 3. État DB inconnu ou partiel => refus absolu
  if [[ "$db_state" == "PARTIAL_OR_UNKNOWN" ]]; then
    append_state_entry "$state_file" "$step_id" "$kind" "AMBIGUOUS" "$file_sha" "db_state_partial_or_unknown"
    guard_die "$MIG_EXIT_AMBIGUOUS" "[${step_id}] postconditions SQL partielles ou inconnues — arrêt et inspection manuelle"
  fi

  # 4. Cas spécifique des préflights en lecture seule (aucune mutation DB)
  if [[ "$kind" == "READONLY_PREFLIGHT" ]]; then
    if [[ "$journal_status" == "PREFLIGHT_PASS" ]]; then
      if [[ "$resume_mode" == "1" ]]; then
        return 10
      fi
      guard_die "$MIG_EXIT_ALREADY_APPLIED" "[${step_id}] préflight déjà validé dans le journal (utiliser --resume après réconciliation)"
    fi
    return 0
  fi

  # 5. Matrice stricte de réconciliation pour les étapes mutantes (TX_MIGRATION / INDEX_NON_TX)
  if [[ "$journal_status" == "NONE" ]]; then
    if [[ "$db_state" == "NOT_APPLIED" && "$db_ledger_sha" == "NONE" ]]; then
      return 0
    fi
    # Divergence critique : validé dans PostgreSQL mais absent du journal local !
    append_state_entry "$state_file" "$step_id" "$kind" "AMBIGUOUS" "$file_sha" "db_applied_without_journal"
    guard_die "$MIG_EXIT_AMBIGUOUS" "[${step_id}] migration déjà appliquée en base (state=${db_state}, ledger=${db_ledger_sha}) mais absente du journal local — réconciliation explicite requise"
  fi

  if [[ "$journal_status" == "COMMITTED" ]]; then
    if [[ "$db_state" == "APPLIED" && "$db_ledger_sha" == "$file_sha" ]]; then
      if [[ "$resume_mode" == "1" ]]; then
        return 10
      fi
      guard_die "$MIG_EXIT_ALREADY_APPLIED" "[${step_id}] étape déjà appliquée et prouvée (COMMITTED + marqueur DB + postconditions)"
    fi
    # Divergence critique : journal dit COMMITTED mais la base ne confirme pas !
    append_state_entry "$state_file" "$step_id" "$kind" "AMBIGUOUS" "$file_sha" "journal_committed_db_mismatch"
    guard_die "$MIG_EXIT_AMBIGUOUS" "[${step_id}] divergence critique : journal=COMMITTED mais DB state=${db_state} ledger=${db_ledger_sha}"
  fi

  # Tout autre état (INTENT, AMBIGUOUS, inconnu) => arrêt obligatoire
  guard_die "$MIG_EXIT_AMBIGUOUS" "[${step_id}] état journal non sûr (${journal_status}) — réconciliation manuelle obligatoire"
}
