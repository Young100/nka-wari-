#!/usr/bin/env bash
# =============================================================================
# NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.2 (LOT B)
# FICHIER : scripts/pg18_7_a2_2b_1/01_install_pg18_7.sh
# OBJET   : Installation isolée de PostgreSQL 18.7 (Debian Bookworm + PGDG)
#           avec isolation APT RÉELLE (listes, caches, sources, apt.conf,
#           preferences et keyring dans APT_ISOLATED_DIR), sans modifier
#           /usr/sbin/policy-rc.d ni les sources APT globales (/etc/apt/*).
# STATUT  : PROPOSITION NON EXÉCUTÉE (syntaxe vérifiée via bash -n uniquement)
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=00_lib_manifest.sh
. "${SCRIPT_DIR}/00_lib_manifest.sh"

# Constantes strictes (alignées sur la liste blanche de 05_cleanup_verified.sh)
readonly EXPECTED_POLICY_SHA256="21a8dca0d6a52cbac52cb7a86178d973616ffb42ea08747e6ff311659ab095e1"
readonly EXPECTED_PGDG_FPR="B97B 0AFC AA1A 47F0 44F2  44A0 7FCC 7D46 ACCC 4CF8"
readonly SYSTEM_DEBIAN_SOURCES="/etc/apt/sources.list.d/debian.sources"
readonly SYSTEM_DEBIAN_KEYRING="/usr/share/keyrings/debian-archive-keyring.gpg"

readonly APT_ISOLATED_DIR="/tmp/nkawari_pg18_apt"
readonly APT_SOURCES_LIST_EMPTY="${APT_ISOLATED_DIR}/sources.list"
readonly APT_SOURCES_PARTS_DIR="${APT_ISOLATED_DIR}/sources.list.d"
readonly APT_CONF_DIR="${APT_ISOLATED_DIR}/apt.conf.d"
readonly APT_PREFS_DIR="${APT_ISOLATED_DIR}/preferences.d"
readonly APT_KEYRINGS_DIR="${APT_ISOLATED_DIR}/keyrings"
readonly APT_LISTS_DIR="${APT_ISOLATED_DIR}/lists"
readonly APT_CACHE_DIR="${APT_ISOLATED_DIR}/cache"
readonly APT_ARCHIVES_DIR="${APT_CACHE_DIR}/archives"
readonly APT_CONF_FILE="${APT_ISOLATED_DIR}/apt.conf"
readonly APT_LIST_FILE="${APT_SOURCES_PARTS_DIR}/nkawari_pgdg_bookworm.list"
readonly APT_DEBIAN_COPY="${APT_SOURCES_PARTS_DIR}/debian.sources"
readonly APT_KEYRING_FILE="${APT_KEYRINGS_DIR}/nkawari-pgdg.gpg"
readonly CREATECLUSTER_CONF_FILE="/etc/postgresql-common/createcluster.d/nkawari_no_autocluster.conf"

readonly PG_CLUSTER_DIR="/var/lib/postgresql/nkawari_pg18_c1/data"
readonly PG_SOCKET_DIR="/var/run/postgresql/nkawari_pg18_c1"
readonly PG_LOG_FILE="/var/log/postgresql/nkawari_pg18_c1.log"
readonly PG_PORT="5432"
readonly PG_VERSION_MAJOR="18"
readonly APP_ROLE="ai_studio_app_user"
readonly ADMIN_ROLE="ai_studio_admin"
readonly ADMIN_PW_FILE="/root/nkawari_pg18_admin.pw"
readonly APP_PW_FILE="/root/nkawari_pg18_app.pw"
readonly MIGRATION_LOG_FILE="/root/nkawari_pg18_migrations.log"
readonly STEPS_STATE_FILE="/root/nkawari_pg18_campaign_steps.state"
readonly BOOTSTRAP_SQL_FILE="${SCRIPT_DIR}/TEST_ONLY_RECONSTRUCTED_BASELINE.sql"
readonly MANIFEST_FILE="/root/nkawari_pg18_campaign.manifest"
readonly REPO_ROOT="/app/applet"

ADMIN_PW=""
APP_PW=""
PROV_TAG=""
CURRENT_STAGE="INIT"

on_exit() {
  local rc=$?
  unset ADMIN_PW APP_PW PROV_TAG || true
  if [[ "$rc" -ne 0 ]]; then
    printf 'ERREUR [install] arrêt à l''étape "%s" (code=%d).\n' "$CURRENT_STAGE" "$rc" >&2
    printf 'Aucun nettoyage destructif automatique n''a été lancé : inspecter les éléments créés manuellement avant reprise.\n' >&2
  fi
}
trap on_exit EXIT

die() {
  printf 'ERREUR [install/%s]: %s\n' "$CURRENT_STAGE" "$1" >&2
  exit 1
}

# =============================================================================
# ÉTAPE 1 — PRÉCONTRÔLES SYSTÈME, ARCHITECTURE, PORT, POLICY-RC.D & CHEMINS
# =============================================================================
CURRENT_STAGE="PRECHECK_SYSTEM"
[[ "$(id -u)" -eq 0 ]] || die "exécution root requise"
refuse_ambient_pg_env

# BEGIN_OS_RELEASE_CHECK
# Vérification Debian 12 (bookworm) et architecture amd64 (fail-closed)
OS_RELEASE_PATH="/etc/os-release"
OS_RELEASE_EXPECTED_LINK="../usr/lib/os-release"
OS_RELEASE_EXPECTED_TARGET="/usr/lib/os-release"
OS_RELEASE_FILE=""

if [[ -L "$OS_RELEASE_PATH" ]]; then
  OS_RELEASE_LINK_RAW="$(readlink -- "$OS_RELEASE_PATH")" \
    || die "impossible de lire le lien symbolique ${OS_RELEASE_PATH}"
  [[ "$OS_RELEASE_LINK_RAW" == "$OS_RELEASE_EXPECTED_LINK" ]] \
    || die "lien symbolique ${OS_RELEASE_PATH} non autorisé: ${OS_RELEASE_LINK_RAW}"
  [[ ! -L "$OS_RELEASE_EXPECTED_TARGET" ]] \
    || die "la cible ${OS_RELEASE_EXPECTED_TARGET} ne doit pas être un lien symbolique"
  OS_RELEASE_TARGET="$(realpath -e -- "$OS_RELEASE_PATH" 2>/dev/null)" \
    || die "cible de ${OS_RELEASE_PATH} introuvable ou lien cassé"
  [[ "$OS_RELEASE_TARGET" == "$OS_RELEASE_EXPECTED_TARGET" ]] \
    || die "cible résolue de ${OS_RELEASE_PATH} non autorisée: ${OS_RELEASE_TARGET}"
  [[ -e "$OS_RELEASE_TARGET" && -f "$OS_RELEASE_TARGET" && ! -L "$OS_RELEASE_TARGET" ]] \
    || die "cible ${OS_RELEASE_TARGET} absente, non régulière ou lien symbolique"
  OS_RELEASE_FILE="$OS_RELEASE_TARGET"
elif [[ -e "$OS_RELEASE_PATH" ]]; then
  [[ -f "$OS_RELEASE_PATH" && ! -L "$OS_RELEASE_PATH" ]] \
    || die "${OS_RELEASE_PATH} n'est pas un fichier régulier"
  OS_RELEASE_FILE="$OS_RELEASE_PATH"
else
  die "${OS_RELEASE_PATH} absent"
fi

read_os_release_field() {
  local file="$1"
  local key="$2"
  local raw_val val
  raw_val="$(awk -v k="$key" '
    BEGIN { c = 0 }
    {
      line = $0
      sub(/\r$/, "", line)
      if (line ~ ("^[[:space:]]*" k "=")) {
        c++
        if (line ~ ("^[[:space:]]+" k "=")) exit 3
        val = substr(line, length(k) + 2)
      }
    }
    END {
      if (c != 1) exit 2
      print val
    }
  ' "$file")" || die "champ ${key} absent, dupliqué ou ambigu dans ${file}"
  val="$raw_val"
  if [[ "$val" =~ ^\"([^\"]*)\"$ ]]; then
    val="${BASH_REMATCH[1]}"
  elif [[ "$val" =~ ^\'([^\']*)\'$ ]]; then
    val="${BASH_REMATCH[1]}"
  fi
  [[ -n "$val" && "$val" =~ ^[a-z0-9._-]+$ ]] \
    || die "valeur du champ ${key} vide, malformée ou ambiguë dans ${file}"
  printf '%s' "$val"
}

OS_ID="$(read_os_release_field "$OS_RELEASE_FILE" "ID")"
OS_VER="$(read_os_release_field "$OS_RELEASE_FILE" "VERSION_ID")"
OS_CODE="$(read_os_release_field "$OS_RELEASE_FILE" "VERSION_CODENAME")"
[[ "$OS_ID" == "debian" && "$OS_VER" == "12" && "$OS_CODE" == "bookworm" ]] \
  || die "distribution non conforme (attendu: debian 12 bookworm, détecté: ${OS_ID} ${OS_VER} ${OS_CODE})"
# END_OS_RELEASE_CHECK
DPKG_ARCH="$(dpkg --print-architecture)"
[[ "$DPKG_ARCH" == "amd64" ]] \
  || die "architecture non validée (attendu: amd64, détecté: ${DPKG_ARCH})"

# Vérification disponibilité du port 127.0.0.1:5432 sans rien démarrer
python3 - << 'EOF_PORT' || die "port 127.0.0.1:5432 déjà occupé ou non bindable"
import socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0)
try:
    s.bind(("127.0.0.1", 5432))
except OSError as exc:
    print(f"Port 5432 indisponible: {exc}", file=sys.stderr)
    sys.exit(1)
finally:
    s.close()
EOF_PORT

# Vérification intégrité de /usr/sbin/policy-rc.d (jamais modifié)
[[ -f /usr/sbin/policy-rc.d && ! -L /usr/sbin/policy-rc.d ]] \
  || die "/usr/sbin/policy-rc.d absent ou lien symbolique"
CURRENT_POLICY_SHA256="$(sha256sum /usr/sbin/policy-rc.d | awk '{print $1}')"
[[ "$CURRENT_POLICY_SHA256" == "$EXPECTED_POLICY_SHA256" ]] \
  || die "empreinte /usr/sbin/policy-rc.d divergente ($CURRENT_POLICY_SHA256)"

# Vérification des sources Debian Bookworm nécessaires aux dépendances
[[ -f "$SYSTEM_DEBIAN_SOURCES" && ! -L "$SYSTEM_DEBIAN_SOURCES" ]] \
  || die "source Debian Bookworm absente: $SYSTEM_DEBIAN_SOURCES"
[[ -f "$SYSTEM_DEBIAN_KEYRING" && ! -L "$SYSTEM_DEBIAN_KEYRING" ]] \
  || die "keyring Debian absent: $SYSTEM_DEBIAN_KEYRING"
if grep -qiE 'ubuntu|jammy|focal|noble|bullseye|trixie' "$SYSTEM_DEBIAN_SOURCES"; then
  die "$SYSTEM_DEBIAN_SOURCES contient une distribution non-Bookworm inattendue"
fi
grep -qE '^Suites:.*\bbookworm\b' "$SYSTEM_DEBIAN_SOURCES" \
  || die "$SYSTEM_DEBIAN_SOURCES ne déclare pas la suite bookworm"

# Vérification baseline & absence de fichiers .env* parasites
[[ -f "$BOOTSTRAP_SQL_FILE" && ! -L "$BOOTSTRAP_SQL_FILE" ]] \
  || die "baseline TEST_ONLY_RECONSTRUCTED_BASELINE.sql manquante"
for env_candidate in \
  .env .env.local .env.development .env.development.local \
  .env.test .env.test.local .env.production .env.production.local; do
  if [[ -e "${REPO_ROOT}/${env_candidate}" || -L "${REPO_ROOT}/${env_candidate}" ]]; then
    die "fichier environnement parasite détecté: ${REPO_ROOT}/${env_candidate}"
  fi
done

# Aucune cible de campagne ne doit préexister
for target in \
  "$APT_ISOLATED_DIR" \
  "$CREATECLUSTER_CONF_FILE" \
  "$PG_CLUSTER_DIR" \
  "$PG_SOCKET_DIR" \
  "$PG_LOG_FILE" \
  "$ADMIN_PW_FILE" \
  "$APP_PW_FILE" \
  "$MIGRATION_LOG_FILE" \
  "$STEPS_STATE_FILE" \
  "/root/nkawari_pg18_migrations.lock" \
  "$MANIFEST_FILE"; do
  [[ ! -e "$target" && ! -L "$target" ]] || die "cible préexistante refusée: $target"
done

# Enregistrement SHA-256 initial des fichiers APT globaux (preuve de non-modification)
GLOBAL_SOURCES_SHA_BEFORE="$(sha256sum /etc/apt/sources.list | awk '{print $1}')"
GLOBAL_DEBIAN_SHA_BEFORE="$(sha256sum "$SYSTEM_DEBIAN_SOURCES" | awk '{print $1}')"

# Génération identifiants uniques de campagne
CAMPAIGN_HEX="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
CAMPAIGN_ID="nkawari-a22b1-c1-${CAMPAIGN_HEX}"
TEST_DB_NAME="nkawari_pg18_test_${CAMPAIGN_HEX:0:12}"
CREATED_AT_UTC="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

# =============================================================================
# ÉTAPE 2 — PRÉPARATION DE L'ENVIRONNEMENT APT RÉELLEMENT ISOLÉ
# =============================================================================
CURRENT_STAGE="PREPARE_ISOLATED_APT"
umask 077
mkdir -m 0700 "$APT_ISOLATED_DIR"
mkdir -m 0700 \
  "$APT_SOURCES_PARTS_DIR" \
  "$APT_CONF_DIR" \
  "$APT_PREFS_DIR" \
  "$APT_KEYRINGS_DIR" \
  "$APT_LISTS_DIR" \
  "${APT_LISTS_DIR}/partial" \
  "$APT_CACHE_DIR" \
  "$APT_ARCHIVES_DIR" \
  "${APT_ARCHIVES_DIR}/partial"
chown -R root:root "$APT_ISOLATED_DIR"

# 2a. sources.list vide => ignore intégralement /etc/apt/sources.list (Ubuntu Jammy)
: > "$APT_SOURCES_LIST_EMPTY"
chmod 0644 "$APT_SOURCES_LIST_EMPTY"

# 2b. Copie des sources Debian Bookworm officielles (nécessaires aux dépendances)
cp --preserve=mode "$SYSTEM_DEBIAN_SOURCES" "$APT_DEBIAN_COPY"
chmod 0644 "$APT_DEBIAN_COPY"

# 2c. Keyring PGDG isolé (hors /etc/apt/trusted.gpg.d et /usr/share/keyrings)
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  | gpg --dearmor -o "$APT_KEYRING_FILE"
chmod 0644 "$APT_KEYRING_FILE"
gpg --no-default-keyring --keyring "$APT_KEYRING_FILE" --fingerprint \
  | grep -qF "$EXPECTED_PGDG_FPR" \
  || die "empreinte GPG PGDG inattendue"

# 2d. Source PGDG Bookworm pointant EXCLUSIVEMENT vers le keyring isolé
cat > "$APT_LIST_FILE" << EOF_APT
deb [signed-by=${APT_KEYRING_FILE} arch=amd64] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main
EOF_APT
chmod 0644 "$APT_LIST_FILE"

# 2e. Pinning strict : Debian Bookworm pour dépendances, PGDG uniquement pour PG 18
cat > "${APT_PREFS_DIR}/99-nkawari-pg18-pin" << 'EOF_PIN'
Package: *
Pin: release o=Debian,n=bookworm
Pin-Priority: 500

Package: postgresql-18 postgresql-client-18 postgresql-common postgresql-client-common libpq5
Pin: release o=apt.postgresql.org,n=bookworm-pgdg
Pin-Priority: 700
EOF_PIN
chmod 0644 "${APT_PREFS_DIR}/99-nkawari-pg18-pin"

# 2f. Configuration APT dédiée (listes, caches, sources, conf.d, preferences isolés)
#     NOTE : Dir::State::status pointe volontairement sur /var/lib/dpkg/status
#     afin que APT connaisse les bibliothèques système déjà installées sans
#     re-télécharger la base Debian.
cat > "$APT_CONF_FILE" << EOF_CONF
Dir::Etc::sourcelist "${APT_SOURCES_LIST_EMPTY}";
Dir::Etc::sourceparts "${APT_SOURCES_PARTS_DIR}";
Dir::Etc::parts "${APT_CONF_DIR}";
Dir::Etc::preferences "${APT_ISOLATED_DIR}/preferences";
Dir::Etc::preferencesparts "${APT_PREFS_DIR}";
Dir::State::lists "${APT_LISTS_DIR}";
Dir::State::status "/var/lib/dpkg/status";
Dir::Cache "${APT_CACHE_DIR}";
Dir::Cache::archives "${APT_ARCHIVES_DIR}";
Dir::Cache::pkgcache "${APT_CACHE_DIR}/pkgcache.bin";
Dir::Cache::srcpkgcache "${APT_CACHE_DIR}/srcpkgcache.bin";
APT::Get::List-Cleanup "1";
Acquire::Languages "none";
EOF_CONF
chmod 0644 "$APT_CONF_FILE"

# =============================================================================
# ÉTAPE 3 — PRÉVENTION AUTO-CLUSTER (postgresql-common) & INSTALLATION 18.7
# =============================================================================
CURRENT_STAGE="PREVENT_AUTO_CLUSTER"
mkdir -p -m 0755 /etc/postgresql-common/createcluster.d
( set -C; cat > "$CREATECLUSTER_CONF_FILE" << 'EOF_CC'
create_main_cluster = false
start_conf = 'manual'
EOF_CC
)
chown root:root "$CREATECLUSTER_CONF_FILE"
chmod 0644 "$CREATECLUSTER_CONF_FILE"
CREATECLUSTER_CONF_META="$(capture_path_meta "$CREATECLUSTER_CONF_FILE")"
CREATECLUSTER_CONF_SHA256="$(sha256sum "$CREATECLUSTER_CONF_FILE" | awk '{print $1}')"

CURRENT_STAGE="APT_UPDATE_AND_POLICY"
apt-get -c "$APT_CONF_FILE" update

CANDIDATE_PG="$(apt-cache -c "$APT_CONF_FILE" policy postgresql-18 | awk '/Candidate:/ {print $2}')"
CANDIDATE_CLIENT="$(apt-cache -c "$APT_CONF_FILE" policy postgresql-client-18 | awk '/Candidate:/ {print $2}')"
[[ "$CANDIDATE_PG" =~ ^18\.7- ]] \
  || die "version candidate postgresql-18 non conforme: ${CANDIDATE_PG:-<ABSENT>} (18.7-* requis)"
[[ "$CANDIDATE_CLIENT" == "$CANDIDATE_PG" ]] \
  || die "versions serveur/client divergentes ($CANDIDATE_PG vs $CANDIDATE_CLIENT)"

CURRENT_STAGE="APT_INSTALL"
DEBIAN_FRONTEND=noninteractive apt-get -c "$APT_CONF_FILE" \
  install -y --no-install-recommends \
  "postgresql-18=${CANDIDATE_PG}" \
  "postgresql-client-18=${CANDIDATE_CLIENT}"

# Vérification post-installation : fichiers globaux et policy-rc.d strictement intacts
[[ "$(sha256sum /usr/sbin/policy-rc.d | awk '{print $1}')" == "$EXPECTED_POLICY_SHA256" ]] \
  || die "/usr/sbin/policy-rc.d modifié après apt-get install"
[[ "$(sha256sum /etc/apt/sources.list | awk '{print $1}')" == "$GLOBAL_SOURCES_SHA_BEFORE" ]] \
  || die "/etc/apt/sources.list global modifié"
[[ "$(sha256sum "$SYSTEM_DEBIAN_SOURCES" | awk '{print $1}')" == "$GLOBAL_DEBIAN_SHA_BEFORE" ]] \
  || die "$SYSTEM_DEBIAN_SOURCES global modifié"

# =============================================================================
# ÉTAPE 4 — INITIALISATION & DÉMARRAGE DU CLUSTER ISOLÉ (127.0.0.1:5432)
# =============================================================================
CURRENT_STAGE="INITDB_CLUSTER"
mkdir -p -m 0700 "$(dirname "$PG_CLUSTER_DIR")"
chown postgres:postgres "$(dirname "$PG_CLUSTER_DIR")"
mkdir -p -m 0775 "$PG_SOCKET_DIR"
chown postgres:postgres "$PG_SOCKET_DIR"
touch "$PG_LOG_FILE"
chown postgres:postgres "$PG_LOG_FILE"
chmod 0640 "$PG_LOG_FILE"

env -i PATH="/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin:/usr/bin:/bin" \
  su -s /bin/bash postgres -c \
  "/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin/initdb -D '${PG_CLUSTER_DIR}' --encoding=UTF8 --locale=C.UTF-8 --auth-local=peer --auth-host=scram-sha-256 --data-checksums"

cat >> "${PG_CLUSTER_DIR}/postgresql.conf" << EOF_PGCONF
# --- Configuration isolée NKA WARI A2.2b-1 / C.1 ---
listen_addresses = '127.0.0.1'
port = ${PG_PORT}
unix_socket_directories = '${PG_SOCKET_DIR}'
unix_socket_permissions = 0770
password_encryption = 'scram-sha-256'
logging_collector = off
timezone = 'UTC'
log_timezone = 'UTC'
EOF_PGCONF

CURRENT_STAGE="START_CLUSTER"
env -i PATH="/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin:/usr/bin:/bin" \
  su -s /bin/bash postgres -c \
  "/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin/pg_ctl -D '${PG_CLUSTER_DIR}' -l '${PG_LOG_FILE}' -w start"

PG_VER_NUM="$(env -i PATH="/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin:/usr/bin:/bin" \
  su -s /bin/bash postgres -c \
  "psql -h '${PG_SOCKET_DIR}' -p '${PG_PORT}' -U postgres -d postgres -Atc 'SHOW server_version_num;'")"
[[ "$PG_VER_NUM" -ge 180007 && "$PG_VER_NUM" -lt 190000 ]] \
  || die "server_version_num inattendu: $PG_VER_NUM ([180007..189999] requis)"

PG_SYSID="$(env -i PATH="/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin:/usr/bin:/bin" \
  su -s /bin/bash postgres -c \
  "psql -h '${PG_SOCKET_DIR}' -p '${PG_PORT}' -U postgres -d postgres -Atc 'SELECT system_identifier::text FROM pg_catalog.pg_control_system();'")"
[[ "$PG_SYSID" =~ ^[0-9]{15,22}$ ]] || die "PG_SYSID extrait invalide: $PG_SYSID"

PROV_TAG="NKAWARI_CAMPAIGN:${CAMPAIGN_ID}:SYSID:${PG_SYSID}"

# =============================================================================
# ÉTAPE 5 — CRÉATION DES RÔLES, DE LA BASE JETABLE, SECRETS & MANIFESTE
# =============================================================================
CURRENT_STAGE="CREATE_ROLES_AND_DB"
ADMIN_PW="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
APP_PW="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"

env -i PATH="/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin:/usr/bin:/bin" \
  ADMIN_PW="$ADMIN_PW" APP_PW="$APP_PW" PROV_TAG="$PROV_TAG" TEST_DB_NAME="$TEST_DB_NAME" \
  su -w ADMIN_PW,APP_PW,PROV_TAG,TEST_DB_NAME -s /bin/bash postgres -c \
  "psql -h '${PG_SOCKET_DIR}' -p '${PG_PORT}' -U postgres -d postgres -v ON_ERROR_STOP=1" << 'EOF_ROLES'
\getenv admin_pw ADMIN_PW
\getenv app_pw APP_PW
\getenv prov_tag PROV_TAG
\getenv test_db TEST_DB_NAME
SELECT pg_catalog.quote_ident(:'test_db') AS test_db_ident \gset
CREATE ROLE ai_studio_admin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'admin_pw';
COMMENT ON ROLE ai_studio_admin IS :'prov_tag';
CREATE ROLE ai_studio_app_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'app_pw';
COMMENT ON ROLE ai_studio_app_user IS :'prov_tag';
CREATE DATABASE :test_db_ident OWNER ai_studio_admin ENCODING 'UTF8' TEMPLATE template0;
COMMENT ON DATABASE :test_db_ident IS :'prov_tag';
REVOKE ALL ON DATABASE :test_db_ident FROM PUBLIC;
GRANT CONNECT ON DATABASE :test_db_ident TO ai_studio_app_user;
EOF_ROLES

umask 077
( set -C; printf '%s\n' "$ADMIN_PW" > "$ADMIN_PW_FILE" )
( set -C; printf '%s\n' "$APP_PW"   > "$APP_PW_FILE" )
( set -C; : > "$MIGRATION_LOG_FILE" )
( set -C; : > "$STEPS_STATE_FILE" )
chown root:root "$ADMIN_PW_FILE" "$APP_PW_FILE" "$MIGRATION_LOG_FILE" "$STEPS_STATE_FILE"
chmod 0600 "$ADMIN_PW_FILE" "$APP_PW_FILE" "$MIGRATION_LOG_FILE" "$STEPS_STATE_FILE"

CURRENT_STAGE="APPLY_RECONSTRUCTED_BASELINE"
env -i PATH="/usr/lib/postgresql/${PG_VERSION_MAJOR}/bin:/usr/bin:/bin" \
  PGPASSWORD="$ADMIN_PW" \
  psql -h 127.0.0.1 -p "$PG_PORT" -U "$ADMIN_ROLE" -d "$TEST_DB_NAME" \
  -v ON_ERROR_STOP=1 -f "$BOOTSTRAP_SQL_FILE"

CURRENT_STAGE="WRITE_MANIFEST"
init_manifest "$MANIFEST_FILE" 0
append_manifest_kv "CAMPAIGN_ID" "$CAMPAIGN_ID" 0
append_manifest_kv "PROV_TAG" "$PROV_TAG" 0
append_manifest_kv "PG_CLUSTER_DIR" "$PG_CLUSTER_DIR" 0
append_manifest_kv "PG_SOCKET_DIR" "$PG_SOCKET_DIR" 0
append_manifest_kv "PG_LOG_FILE" "$PG_LOG_FILE" 0
append_manifest_kv "PG_PORT" "$PG_PORT" 0
append_manifest_kv "PG_VERSION_NUM" "$PG_VER_NUM" 0
append_manifest_kv "PG_SYSID" "$PG_SYSID" 0
append_manifest_kv "TEST_DB_NAME" "$TEST_DB_NAME" 0
append_manifest_kv "APP_ROLE" "$APP_ROLE" 0
append_manifest_kv "ADMIN_ROLE" "$ADMIN_ROLE" 0
append_manifest_kv "POLICY_RCD_SHA256" "$EXPECTED_POLICY_SHA256" 0
append_manifest_kv "APT_ISOLATED_DIR" "$APT_ISOLATED_DIR" 0
append_manifest_kv "APT_LIST_FILE" "$APT_LIST_FILE" 0
append_manifest_kv "APT_KEYRING_FILE" "$APT_KEYRING_FILE" 0
append_manifest_kv "APT_CONF_FILE" "$APT_CONF_FILE" 0
append_manifest_kv "CREATECLUSTER_CONF_FILE" "$CREATECLUSTER_CONF_FILE" 0
append_manifest_kv "CREATECLUSTER_CONF_META" "$CREATECLUSTER_CONF_META" 0
append_manifest_kv "CREATECLUSTER_CONF_SHA256" "$CREATECLUSTER_CONF_SHA256" 0
append_manifest_kv "ADMIN_PW_FILE" "$ADMIN_PW_FILE" 0
append_manifest_kv "ADMIN_PW_META" "$(capture_path_meta "$ADMIN_PW_FILE")" 0
append_manifest_kv "APP_PW_FILE" "$APP_PW_FILE" 0
append_manifest_kv "APP_PW_META" "$(capture_path_meta "$APP_PW_FILE")" 0
append_manifest_kv "MIGRATION_LOG_FILE" "$MIGRATION_LOG_FILE" 0
append_manifest_kv "STEPS_STATE_FILE" "$STEPS_STATE_FILE" 0
append_manifest_kv "BOOTSTRAP_SQL_FILE" "$BOOTSTRAP_SQL_FILE" 0
append_manifest_kv "CLUSTER_DIR_META" "$(capture_path_meta "$PG_CLUSTER_DIR")" 0
append_manifest_kv "SOCKET_DIR_META" "$(capture_path_meta "$PG_SOCKET_DIR")" 0
append_manifest_kv "APT_DIR_META" "$(capture_path_meta "$APT_ISOLATED_DIR")" 0
append_manifest_kv "PG_LOG_META" "$(capture_path_meta "$PG_LOG_FILE")" 0
append_manifest_kv "MIGRATION_LOG_META" "$(capture_path_meta "$MIGRATION_LOG_FILE")" 0
append_manifest_kv "STEPS_STATE_META" "$(capture_path_meta "$STEPS_STATE_FILE")" 0
append_manifest_kv "MANIFEST_SELF_NOTE" "TEST_ONLY_DISPOSABLE_CAMPAIGN" 0
append_manifest_kv "CREATED_AT_UTC" "$CREATED_AT_UTC" 0

CURRENT_STAGE="DONE"
printf 'INSTALL OK — CAMPAIGN_ID=%s TEST_DB=%s SYSID=%s PG_VER=%s\n' \
  "$CAMPAIGN_ID" "$TEST_DB_NAME" "$PG_SYSID" "$PG_VER_NUM"
