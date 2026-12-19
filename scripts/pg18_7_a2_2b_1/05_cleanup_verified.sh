#!/usr/bin/env bash
# =============================================================================
# NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.3 (LOT C)
# FICHIER : scripts/pg18_7_a2_2b_1/05_cleanup_verified.sh
# OBJET   : Nettoyage fail-closed sur LISTE BLANCHE DE CHEMINS CONSTANTS,
#           délégant chaque suppression à 05_cleanup_guard.py (2 passes
#           dir_fd / O_NOFOLLOW, zéro suppression silencieuse de symlink ou
#           d'entrée inconnue, détection TOCTOU dev/ino/uid/gid/mode/SHA-256),
#           sans jamais désinstaller automatiquement les paquets PostgreSQL.
# STATUT  : PROPOSITION NON EXÉCUTÉE (syntaxe vérifiée via bash -n uniquement)
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=00_lib_manifest.sh
. "${SCRIPT_DIR}/00_lib_manifest.sh"

# LISTE BLANCHE STRICTE DE CHEMINS CONSTANTS (jamais d'arbitraire issu du manifeste)
readonly WL_CLUSTER_DIR="/var/lib/postgresql/nkawari_pg18_c1/data"
readonly WL_CLUSTER_PARENT="/var/lib/postgresql/nkawari_pg18_c1"
readonly WL_SOCKET_DIR="/var/run/postgresql/nkawari_pg18_c1"
readonly WL_PG_LOG_FILE="/var/log/postgresql/nkawari_pg18_c1.log"
readonly WL_APT_ISOLATED_DIR="/tmp/nkawari_pg18_apt"
readonly WL_CREATECLUSTER_CONF="/etc/postgresql-common/createcluster.d/nkawari_no_autocluster.conf"
readonly WL_ADMIN_PW_FILE="/root/nkawari_pg18_admin.pw"
readonly WL_APP_PW_FILE="/root/nkawari_pg18_app.pw"
readonly WL_MIGRATION_LOG_FILE="/root/nkawari_pg18_migrations.log"
readonly WL_STEPS_STATE_FILE="/root/nkawari_pg18_campaign_steps.state"
readonly WL_LOCK_FILE="/root/nkawari_pg18_migrations.lock"
readonly WL_MANIFEST_FILE="/root/nkawari_pg18_campaign.manifest"
readonly WL_PORT="5432"
readonly CLEANUP_SQL="${SCRIPT_DIR}/05_cleanup_verified.sql"
readonly CLEANUP_GUARD="${SCRIPT_DIR}/05_cleanup_guard.py"

die() {
  printf 'ERREUR [cleanup]: %s\n' "$1" >&2
  exit 1
}

assert_no_pg_processes_for_cluster() {
  python3 - "$WL_CLUSTER_DIR" << 'EOF_PROC'
import os, sys
target = sys.argv[1]
hits = []
for entry in os.listdir("/proc"):
    if not entry.isdigit():
        continue
    try:
        with open(f"/proc/{entry}/cmdline", "rb") as f:
            cmd = f.read().decode("utf-8", "ignore")
    except OSError:
        continue
    if "postgres" in cmd and target in cmd:
        hits.append(f"pid={entry}")
if hits:
    sys.exit(f"Refus cleanup : processus PostgreSQL actifs détectés pour {target}: {', '.join(hits)}")
EOF_PROC
}

# =============================================================================
# 0. PRÉCONTRÔLES STRICTS & CONCORDANCE MANIFESTE vs LISTE BLANCHE CONSTANTE
# =============================================================================
[[ "$(id -u)" -eq 0 ]] || die "exécution root requise"
refuse_ambient_pg_env
[[ -f "$CLEANUP_GUARD" && ! -L "$CLEANUP_GUARD" ]] || die "05_cleanup_guard.py introuvable"
[[ -f "$CLEANUP_SQL" && ! -L "$CLEANUP_SQL" ]] || die "05_cleanup_verified.sql introuvable"

load_manifest_strict "$WL_MANIFEST_FILE" 0

[[ "$(get_manifest_value "PG_CLUSTER_DIR")" == "$WL_CLUSTER_DIR" ]] || die "PG_CLUSTER_DIR non conforme à la liste blanche"
[[ "$(get_manifest_value "PG_SOCKET_DIR")" == "$WL_SOCKET_DIR" ]] || die "PG_SOCKET_DIR non conforme à la liste blanche"
[[ "$(get_manifest_value "PG_LOG_FILE")" == "$WL_PG_LOG_FILE" ]] || die "PG_LOG_FILE non conforme à la liste blanche"
[[ "$(get_manifest_value "APT_ISOLATED_DIR")" == "$WL_APT_ISOLATED_DIR" ]] || die "APT_ISOLATED_DIR non conforme à la liste blanche"
[[ "$(get_manifest_value "CREATECLUSTER_CONF_FILE")" == "$WL_CREATECLUSTER_CONF" ]] || die "CREATECLUSTER_CONF_FILE non conforme"
[[ "$(get_manifest_value "ADMIN_PW_FILE")" == "$WL_ADMIN_PW_FILE" ]] || die "ADMIN_PW_FILE non conforme"
[[ "$(get_manifest_value "APP_PW_FILE")" == "$WL_APP_PW_FILE" ]] || die "APP_PW_FILE non conforme"
[[ "$(get_manifest_value "MIGRATION_LOG_FILE")" == "$WL_MIGRATION_LOG_FILE" ]] || die "MIGRATION_LOG_FILE non conforme"
[[ "$(get_manifest_value "STEPS_STATE_FILE")" == "$WL_STEPS_STATE_FILE" ]] || die "STEPS_STATE_FILE non conforme"
[[ "$(get_manifest_value "PG_PORT")" == "$WL_PORT" ]] || die "PG_PORT non conforme"

EXP_SYSID="$(get_manifest_value "PG_SYSID")"
EXP_TAG="$(get_manifest_value "PROV_TAG")"
TARGET_DB="$(get_manifest_value "TEST_DB_NAME")"
POLICY_SHA_EXP="$(get_manifest_value "POLICY_RCD_SHA256")"
CC_SHA_EXP="$(get_manifest_value "CREATECLUSTER_CONF_SHA256")"

# Vérification qu'aucun runner de migration ne détient le verrou exclusif
if [[ -f "$WL_LOCK_FILE" && ! -L "$WL_LOCK_FILE" ]]; then
  exec 9<>"$WL_LOCK_FILE"
  if ! flock -n 9; then
    die "verrou de migration encore détenu (${WL_LOCK_FILE}) — nettoyage refusé"
  fi
fi

# =============================================================================
# 1. SUPPRESSION SQL CONTRÔLÉE (PROVENANCE AVANT CHAQUE DROP, ZÉRO CASCADE)
# =============================================================================
env -i \
  PATH="/usr/lib/postgresql/18/bin:/usr/bin:/bin" \
  EXP_SYSID="$EXP_SYSID" \
  EXP_TAG="$EXP_TAG" \
  TARGET_DB="$TARGET_DB" \
  DOTENV_CONFIG_PATH="/dev/null" \
  su -w EXP_SYSID,EXP_TAG,TARGET_DB -s /bin/bash postgres -c \
  "psql -h '${WL_SOCKET_DIR}' -p '${WL_PORT}' -U postgres -d postgres -v ON_ERROR_STOP=1 -f '${CLEANUP_SQL}'"

ACTIVE_SESSIONS="$(env -i PATH="/usr/lib/postgresql/18/bin:/usr/bin:/bin" \
  su -s /bin/bash postgres -c \
  "psql -h '${WL_SOCKET_DIR}' -p '${WL_PORT}' -U postgres -d postgres -Atc 'SELECT COUNT(*) FROM pg_catalog.pg_stat_activity WHERE pid <> pg_catalog.pg_backend_pid() AND backend_type = '\''client backend'\'';'")"
[[ "$ACTIVE_SESSIONS" == "0" ]] || die "$ACTIVE_SESSIONS sessions clientes PostgreSQL encore actives"

# =============================================================================
# 2. ARRÊT PROPRE DU CLUSTER ISOLÉ & PREUVE D'ABSENCE DE PROCESSUS
# =============================================================================
env -i PATH="/usr/lib/postgresql/18/bin:/usr/bin:/bin" \
  su -s /bin/bash postgres -c \
  "/usr/lib/postgresql/18/bin/pg_ctl -D '${WL_CLUSTER_DIR}' -m fast -w stop"

if env -i PATH="/usr/lib/postgresql/18/bin:/usr/bin:/bin" \
     su -s /bin/bash postgres -c \
     "/usr/lib/postgresql/18/bin/pg_ctl -D '${WL_CLUSTER_DIR}' status" >/dev/null 2>&1; then
  die "cluster PostgreSQL encore actif après pg_ctl stop"
fi
assert_no_pg_processes_for_cluster

# =============================================================================
# 3. CONTRÔLE D'INTÉGRITÉ INTACTE DE /usr/sbin/policy-rc.d
# =============================================================================
POLICY_SHA_NOW="$(sha256sum /usr/sbin/policy-rc.d | awk '{print $1}')"
[[ "$POLICY_SHA_NOW" == "$POLICY_SHA_EXP" ]] \
  || die "ALERTE: /usr/sbin/policy-rc.d altéré ($POLICY_SHA_NOW vs $POLICY_SHA_EXP)"

# =============================================================================
# 4. SUPPRESSION FAIL-CLOSED 2 PASSES (dir_fd / O_NOFOLLOW / ALLOWLIST)
# =============================================================================
python3 "$CLEANUP_GUARD" "$WL_ADMIN_PW_FILE"      "$(get_manifest_value "ADMIN_PW_META")"          "regular_file" ""
python3 "$CLEANUP_GUARD" "$WL_APP_PW_FILE"        "$(get_manifest_value "APP_PW_META")"            "regular_file" ""
python3 "$CLEANUP_GUARD" "$WL_CREATECLUSTER_CONF" "$(get_manifest_value "CREATECLUSTER_CONF_META")" "regular_file" "$CC_SHA_EXP"
python3 "$CLEANUP_GUARD" "$WL_PG_LOG_FILE"        "$(get_manifest_value "PG_LOG_META")"            "regular_file" ""
python3 "$CLEANUP_GUARD" "$WL_MIGRATION_LOG_FILE" "$(get_manifest_value "MIGRATION_LOG_META")"     "regular_file" ""
python3 "$CLEANUP_GUARD" "$WL_STEPS_STATE_FILE"   "$(get_manifest_value "STEPS_STATE_META")"       "regular_file" ""

# Répertoires récursifs : refus strict de tout symlink, fichier spécial, montage ou entrée inconnue
python3 "$CLEANUP_GUARD" "$WL_SOCKET_DIR"         "$(get_manifest_value "SOCKET_DIR_META")"        "pg_socket"    ""
python3 "$CLEANUP_GUARD" "$WL_CLUSTER_DIR"        "$(get_manifest_value "CLUSTER_DIR_META")"       "pg_cluster"   ""
python3 "$CLEANUP_GUARD" "$WL_APT_ISOLATED_DIR"   "$(get_manifest_value "APT_DIR_META")"           "apt_isolated" ""

# Parent vide uniquement (refus non-vide ou symlink)
if [[ -d "$WL_CLUSTER_PARENT" && ! -L "$WL_CLUSTER_PARENT" ]]; then
  rmdir -- "$WL_CLUSTER_PARENT" 2>/dev/null || true
fi

# Manifeste supprimé en dernier via contrôle exact de ses métadonnées
MANIFEST_META="${MANIFEST_DEV}:${MANIFEST_INODE}:0:0:600:f"
python3 "$CLEANUP_GUARD" "$WL_MANIFEST_FILE" "$MANIFEST_META" "regular_file" ""

# NOTE : Le fichier de verrou /root/nkawari_pg18_migrations.lock est conservé (0 octet / metadata)
# pour ne pas provoquer de split-brain flock si un processus tardif tente de s'y attacher.
# Aucun paquet PostgreSQL n'est désinstallé automatiquement.
printf 'CLEANUP VERIFIED OK — policy-rc.d intact (%s) — paquets PostgreSQL conservés\n' "$POLICY_SHA_NOW"
