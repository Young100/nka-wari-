#!/usr/bin/env bash
# =============================================================================
# NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.2
# FICHIER : scripts/pg18_7_a2_2b_1/00_lib_manifest.sh
# OBJET   : Bibliothèque stricte de gestion du manifeste de campagne
#           (format KEY=VALUE non exécutable, zéro source/eval, création
#           exclusive 0600 root:root, contrôle inode/métadonnées, liste
#           blanche fermée de clés et empreintes de provenance TOCTOU)
# STATUT  : PROPOSITION NON EXÉCUTÉE (testable via fixtures temporaires)
# =============================================================================

# Ce fichier est sourcé par les scripts 01/03/04/05.
MANIFEST_DEFAULT_PATH="/root/nkawari_pg18_campaign.manifest"
MANIFEST_PATH="${MANIFEST_PATH:-$MANIFEST_DEFAULT_PATH}"
MANIFEST_INODE=""
MANIFEST_DEV=""
declare -A MANIFEST_KV=()

readonly -a MANIFEST_ALLOWED_KEYS=(
  "CAMPAIGN_ID"
  "PROV_TAG"
  "PG_CLUSTER_DIR"
  "PG_SOCKET_DIR"
  "PG_LOG_FILE"
  "PG_PORT"
  "PG_VERSION_NUM"
  "PG_SYSID"
  "TEST_DB_NAME"
  "APP_ROLE"
  "ADMIN_ROLE"
  "POLICY_RCD_SHA256"
  "APT_ISOLATED_DIR"
  "APT_LIST_FILE"
  "APT_KEYRING_FILE"
  "APT_CONF_FILE"
  "CREATECLUSTER_CONF_FILE"
  "CREATECLUSTER_CONF_META"
  "CREATECLUSTER_CONF_SHA256"
  "ADMIN_PW_FILE"
  "ADMIN_PW_META"
  "APP_PW_FILE"
  "APP_PW_META"
  "MIGRATION_LOG_FILE"
  "STEPS_STATE_FILE"
  "BOOTSTRAP_SQL_FILE"
  "CLUSTER_DIR_META"
  "SOCKET_DIR_META"
  "APT_DIR_META"
  "PG_LOG_META"
  "MIGRATION_LOG_META"
  "STEPS_STATE_META"
  "MANIFEST_SELF_NOTE"
  "CREATED_AT_UTC"
)

readonly -a MANIFEST_REQUIRED_KEYS=(
  "CAMPAIGN_ID"
  "PROV_TAG"
  "PG_CLUSTER_DIR"
  "PG_SOCKET_DIR"
  "PG_LOG_FILE"
  "PG_PORT"
  "PG_VERSION_NUM"
  "PG_SYSID"
  "TEST_DB_NAME"
  "APP_ROLE"
  "ADMIN_ROLE"
  "POLICY_RCD_SHA256"
  "APT_ISOLATED_DIR"
  "APT_LIST_FILE"
  "APT_KEYRING_FILE"
  "APT_CONF_FILE"
  "CREATECLUSTER_CONF_FILE"
  "CREATECLUSTER_CONF_META"
  "CREATECLUSTER_CONF_SHA256"
  "ADMIN_PW_FILE"
  "ADMIN_PW_META"
  "APP_PW_FILE"
  "APP_PW_META"
  "MIGRATION_LOG_FILE"
  "STEPS_STATE_FILE"
  "BOOTSTRAP_SQL_FILE"
  "CLUSTER_DIR_META"
  "SOCKET_DIR_META"
  "APT_DIR_META"
  "PG_LOG_META"
  "MIGRATION_LOG_META"
  "STEPS_STATE_META"
  "CREATED_AT_UTC"
)

die_manifest() {
  printf 'ERREUR [manifest]: %s\n' "$1" >&2
  exit 1
}

manifest_assert_no_shell_meta() {
  local val="$1"
  # Rejette tout caractère de contrôle, espace, guillemet, substitution ou séparateur shell
  if [[ "$val" =~ [[:space:]\;\|\&\$\`\'\"\<\>\(\)\{\}\[\]\*\?\\] ]]; then
    die_manifest "caractère métashell interdit dans la valeur du manifeste"
  fi
}

# Format métadonnées stat : dev:ino:uid:gid:mode_octal:type_code (type_code: f|d)
validate_meta_tuple() {
  local key="$1"
  local val="$2"
  [[ "$val" =~ ^[0-9]+:[0-9]+:[0-9]+:[0-9]+:[0-7]{3,4}:[fd]$ ]] \
    || die_manifest "métadonnée $key malformée ($val)"
}

validate_manifest_value() {
  local key="$1"
  local val="$2"
  [[ -n "$val" ]] || die_manifest "valeur vide interdite pour $key"
  manifest_assert_no_shell_meta "$val"

  case "$key" in
    CAMPAIGN_ID)
      [[ "$val" =~ ^nkawari-a22b1-c1-[0-9a-f]{32}$ ]] || die_manifest "CAMPAIGN_ID malformé"
      ;;
    PROV_TAG)
      [[ "$val" =~ ^NKAWARI_CAMPAIGN:nkawari-a22b1-c1-[0-9a-f]{32}:SYSID:[0-9]{15,22}$ ]] \
        || die_manifest "PROV_TAG malformé"
      ;;
    PG_CLUSTER_DIR)
      [[ "$val" == "/var/lib/postgresql/nkawari_pg18_c1/data" ]] || die_manifest "PG_CLUSTER_DIR hors liste blanche"
      ;;
    PG_SOCKET_DIR)
      [[ "$val" == "/var/run/postgresql/nkawari_pg18_c1" ]] || die_manifest "PG_SOCKET_DIR hors liste blanche"
      ;;
    PG_LOG_FILE)
      [[ "$val" == "/var/log/postgresql/nkawari_pg18_c1.log" ]] || die_manifest "PG_LOG_FILE hors liste blanche"
      ;;
    PG_PORT)
      [[ "$val" == "5432" ]] || die_manifest "PG_PORT doit valoir exactement 5432"
      ;;
    PG_VERSION_NUM)
      [[ "$val" =~ ^(1800(0[7-9]|[1-9][0-9])|18[0-9]{4})$ ]] || die_manifest "PG_VERSION_NUM hors plage [180007..189999]"
      if [[ "$val" -lt 180007 || "$val" -ge 190000 ]]; then
        die_manifest "PG_VERSION_NUM hors plage [180007..189999]"
      fi
      ;;
    PG_SYSID)
      [[ "$val" =~ ^[0-9]{15,22}$ ]] || die_manifest "PG_SYSID malformé"
      ;;
    TEST_DB_NAME)
      [[ "$val" =~ ^nkawari_pg18_test_[a-f0-9]{12}$ ]] || die_manifest "TEST_DB_NAME malformé"
      ;;
    APP_ROLE)
      [[ "$val" == "ai_studio_app_user" ]] || die_manifest "APP_ROLE invalide"
      ;;
    ADMIN_ROLE)
      [[ "$val" == "ai_studio_admin" ]] || die_manifest "ADMIN_ROLE invalide"
      ;;
    POLICY_RCD_SHA256|CREATECLUSTER_CONF_SHA256)
      [[ "$val" =~ ^[0-9a-f]{64}$ ]] || die_manifest "$key SHA-256 malformé"
      ;;
    APT_ISOLATED_DIR)
      [[ "$val" == "/tmp/nkawari_pg18_apt" ]] || die_manifest "APT_ISOLATED_DIR hors liste blanche"
      ;;
    APT_LIST_FILE)
      [[ "$val" == "/tmp/nkawari_pg18_apt/sources.list.d/nkawari_pgdg_bookworm.list" ]] \
        || die_manifest "APT_LIST_FILE hors liste blanche isolée"
      ;;
    APT_KEYRING_FILE)
      [[ "$val" == "/tmp/nkawari_pg18_apt/keyrings/nkawari-pgdg.gpg" ]] \
        || die_manifest "APT_KEYRING_FILE hors liste blanche isolée"
      ;;
    APT_CONF_FILE)
      [[ "$val" == "/tmp/nkawari_pg18_apt/apt.conf" ]] \
        || die_manifest "APT_CONF_FILE hors liste blanche isolée"
      ;;
    CREATECLUSTER_CONF_FILE)
      [[ "$val" == "/etc/postgresql-common/createcluster.d/nkawari_no_autocluster.conf" ]] \
        || die_manifest "CREATECLUSTER_CONF_FILE hors liste blanche"
      ;;
    ADMIN_PW_FILE)
      [[ "$val" == "/root/nkawari_pg18_admin.pw" ]] || die_manifest "ADMIN_PW_FILE hors liste blanche"
      ;;
    APP_PW_FILE)
      [[ "$val" == "/root/nkawari_pg18_app.pw" ]] || die_manifest "APP_PW_FILE hors liste blanche"
      ;;
    MIGRATION_LOG_FILE)
      [[ "$val" == "/root/nkawari_pg18_migrations.log" ]] || die_manifest "MIGRATION_LOG_FILE hors liste blanche"
      ;;
    STEPS_STATE_FILE)
      [[ "$val" == "/root/nkawari_pg18_campaign_steps.state" ]] || die_manifest "STEPS_STATE_FILE hors liste blanche"
      ;;
    BOOTSTRAP_SQL_FILE)
      [[ "$val" =~ ^/[A-Za-z0-9_./-]+/TEST_ONLY_RECONSTRUCTED_BASELINE\.sql$ ]] \
        || die_manifest "BOOTSTRAP_SQL_FILE invalide"
      ;;
    CREATECLUSTER_CONF_META|ADMIN_PW_META|APP_PW_META|CLUSTER_DIR_META|SOCKET_DIR_META|APT_DIR_META|PG_LOG_META|MIGRATION_LOG_META|STEPS_STATE_META)
      validate_meta_tuple "$key" "$val"
      ;;
    MANIFEST_SELF_NOTE)
      [[ "$val" == "TEST_ONLY_DISPOSABLE_CAMPAIGN" ]] || die_manifest "MANIFEST_SELF_NOTE invalide"
      ;;
    CREATED_AT_UTC)
      [[ "$val" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] \
        || die_manifest "CREATED_AT_UTC malformé"
      ;;
    *)
      die_manifest "clé non autorisée: $key"
      ;;
  esac
}

# Capture le tuple exact dev:ino:uid:gid:mode_octal:type_code sans suivre les symlinks
capture_path_meta() {
  local target="$1"
  [[ ! -L "$target" ]] || die_manifest "lien symbolique interdit pour capture_path_meta: $target"
  local ftype=""
  if [[ -f "$target" ]]; then
    ftype="f"
  elif [[ -d "$target" ]]; then
    ftype="d"
  else
    die_manifest "type non supporté ou absent pour capture_path_meta: $target"
  fi
  local tuple
  tuple="$(stat -c '%d:%i:%u:%g:%a' "$target"):${ftype}"
  validate_meta_tuple "capture" "$tuple"
  printf '%s' "$tuple"
}

init_manifest() {
  local path="${1:-$MANIFEST_PATH}"
  local req_uid="${2:-0}"
  [[ "$(id -u)" -eq "$req_uid" ]] || die_manifest "UID inattendu pour créer le manifeste (requis=$req_uid)"
  [[ ! -e "$path" && ! -L "$path" ]] || die_manifest "refus d'écrasement: $path existe déjà"

  local old_umask
  old_umask="$(umask)"
  umask 077
  if ! ( set -C; : > "$path" ); then
    umask "$old_umask"
    die_manifest "création exclusive impossible pour $path"
  fi
  umask "$old_umask"

  if [[ "$req_uid" -eq 0 ]]; then
    chown root:root "$path"
  fi
  chmod 0600 "$path"

  local meta
  meta="$(stat -c '%u:%g:%a:%h' "$path")"
  [[ "$meta" == "${req_uid}:${req_uid}:600:1" ]] \
    || die_manifest "métadonnées manifeste inattendues ($meta)"

  MANIFEST_PATH="$path"
  MANIFEST_DEV="$(stat -c '%d' "$path")"
  MANIFEST_INODE="$(stat -c '%i' "$path")"
  [[ "$MANIFEST_INODE" =~ ^[0-9]+$ && "$MANIFEST_DEV" =~ ^[0-9]+$ ]] \
    || die_manifest "dev/inode invalide pour $path"
  MANIFEST_KV=()
}

append_manifest_kv() {
  local key="$1"
  local val="$2"
  local req_uid="${3:-0}"
  [[ -n "$MANIFEST_INODE" && -n "$MANIFEST_DEV" ]] || die_manifest "manifeste non initialisé"
  [[ ! -L "$MANIFEST_PATH" && -f "$MANIFEST_PATH" ]] || die_manifest "manifeste absent ou lien symbolique"
  [[ "$(stat -c '%d:%i:%u:%g:%a:%h' "$MANIFEST_PATH")" == "${MANIFEST_DEV}:${MANIFEST_INODE}:${req_uid}:${req_uid}:600:1" ]] \
    || die_manifest "substitution/modification métadonnées détectée sur $MANIFEST_PATH"

  validate_manifest_value "$key" "$val"
  [[ -z "${MANIFEST_KV[$key]+x}" ]] || die_manifest "clé dupliquée interdite: $key"

  printf '%s=%s\n' "$key" "$val" >> "$MANIFEST_PATH"
  MANIFEST_KV["$key"]="$val"
}

load_manifest_strict() {
  local path="${1:-$MANIFEST_PATH}"
  local req_uid="${2:-0}"
  [[ "$(id -u)" -eq "$req_uid" ]] || die_manifest "UID inattendu pour lire le manifeste (requis=$req_uid)"
  [[ -f "$path" && ! -L "$path" ]] || die_manifest "manifeste introuvable ou lien symbolique: $path"

  local meta
  meta="$(stat -c '%u:%g:%a:%h' "$path")"
  [[ "$meta" == "${req_uid}:${req_uid}:600:1" ]] \
    || die_manifest "métadonnées manifeste refusées ($meta ; attendu ${req_uid}:${req_uid}:600:1)"

  local real_path
  real_path="$(realpath -e "$path")"
  [[ "$real_path" == "$path" ]] || die_manifest "chemin canonique différent: $real_path"

  MANIFEST_PATH="$path"
  MANIFEST_DEV="$(stat -c '%d' "$path")"
  MANIFEST_INODE="$(stat -c '%i' "$path")"
  MANIFEST_KV=()

  local line lineno=0 key val
  while IFS= read -r line || [[ -n "$line" ]]; do
    lineno=$((lineno + 1))
    [[ -n "$line" ]] || die_manifest "ligne vide interdite (ligne $lineno)"
    [[ "$line" =~ ^([A-Z0-9_]+)=(.+)$ ]] || die_manifest "format invalide (ligne $lineno)"
    key="${BASH_REMATCH[1]}"
    val="${BASH_REMATCH[2]}"
    validate_manifest_value "$key" "$val"
    [[ -z "${MANIFEST_KV[$key]+x}" ]] || die_manifest "clé dupliquée (ligne $lineno): $key"
    MANIFEST_KV["$key"]="$val"
  done < "$path"

  local req
  for req in "${MANIFEST_REQUIRED_KEYS[@]}"; do
    [[ -n "${MANIFEST_KV[$req]+x}" ]] || die_manifest "clé obligatoire absente: $req"
  done

  local expected_tag="NKAWARI_CAMPAIGN:${MANIFEST_KV[CAMPAIGN_ID]}:SYSID:${MANIFEST_KV[PG_SYSID]}"
  [[ "${MANIFEST_KV[PROV_TAG]}" == "$expected_tag" ]] \
    || die_manifest "incohérence PROV_TAG vs CAMPAIGN_ID/PG_SYSID"
}

get_manifest_value() {
  local key="$1"
  [[ -n "${MANIFEST_KV[$key]+x}" ]] || die_manifest "clé inconnue demandée: $key"
  printf '%s' "${MANIFEST_KV[$key]}"
}

refuse_ambient_pg_env() {
  local v
  for v in PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGPASSFILE \
           PGSERVICE PGSERVICEFILE PGSYSCONFDIR PGOPTIONS PGSSLMODE; do
    if [[ -n "${!v+x}" && -n "${!v}" ]]; then
      die_manifest "variable d'environnement PostgreSQL ambiante interdite: $v"
    fi
  done
}
