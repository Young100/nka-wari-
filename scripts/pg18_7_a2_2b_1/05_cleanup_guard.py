#!/usr/bin/env python3
# =============================================================================
# NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.3 (LOT C)
# FICHIER : scripts/pg18_7_a2_2b_1/05_cleanup_guard.py
# OBJET   : Suppression fail-closed et anti-TOCTOU par descripteurs de
#           répertoire (O_DIRECTORY | O_NOFOLLOW) en 2 passes :
#           - Passe 1 (lecture seule) : vérifie chemin canonique, parents
#             sans symlink, dev/ino/uid/gid/mode/type de la cible, absence
#             totale de symlinks, fichiers spéciaux, points de montage
#             inter-périphériques et entrées de premier niveau inconnues.
#           - Passe 2 : revérifie (dev, ino) sur chaque entrée avant unlink/
#             rmdir via dir_fd épinglé. Refuse toute suppression partielle
#             d'éléments non authentifiés.
# STATUT  : PROPOSITION (testée hors ligne uniquement sur fixtures /tmp)
# =============================================================================
import hashlib
import os
import stat
import sys
from typing import Dict, List, Set, Tuple

O_FLAGS_DIR = os.O_RDONLY | os.O_DIRECTORY | getattr(os, "O_NOFOLLOW", 0)
O_FLAGS_FILE = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)

# Listes blanches strictes des entrées autorisées par périmètre de campagne
TOP_LEVEL_ALLOWLISTS: Dict[str, Set[str]] = {
    "pg_cluster": {
        "PG_VERSION",
        "base",
        "global",
        "pg_commit_ts",
        "pg_dynshmem",
        "pg_hba.conf",
        "pg_ident.conf",
        "pg_logical",
        "pg_multixact",
        "pg_notify",
        "pg_replslot",
        "pg_serial",
        "pg_snapshots",
        "pg_stat",
        "pg_stat_tmp",
        "pg_subtrans",
        "pg_tblspc",
        "pg_twophase",
        "pg_wal",
        "pg_xact",
        "postgresql.auto.conf",
        "postgresql.conf",
        "current_logfiles",
        "postmaster.opts",
    },
    "pg_socket": set(),  # DOIT être totalement vide après pg_ctl stop
    "apt_isolated": {
        "apt.conf",
        "sources.list",
        "sources.list.d",
        "apt.conf.d",
        "preferences",
        "preferences.d",
        "keyrings",
        "lists",
        "cache",
    },
}


def fail(msg: str, code: int = 1) -> None:
    print(f"ERREUR [cleanup-guard]: {msg}", file=sys.stderr)
    sys.exit(code)


def parse_meta(meta_str: str) -> Tuple[int, int, int, int, int, str]:
    try:
        dev_s, ino_s, uid_s, gid_s, mode_s, ftype = meta_str.split(":")
        if ftype not in ("f", "d"):
            raise ValueError(f"type invalide: {ftype}")
        return int(dev_s), int(ino_s), int(uid_s), int(gid_s), int(mode_s, 8), ftype
    except Exception as exc:
        fail(f"métadonnées attendues invalides ({meta_str}): {exc}", 64)
        raise


def open_parent_dirfd(target_path: str) -> Tuple[int, str]:
    if not os.path.isabs(target_path) or os.path.normpath(target_path) != target_path:
        fail(f"chemin non absolu ou non canonique refusé: {target_path}", 65)
    parts = [p for p in target_path.split("/") if p]
    if len(parts) < 2:
        fail(f"chemin trop court refusé: {target_path}", 65)

    cur_fd = os.open("/", O_FLAGS_DIR)
    try:
        for comp in parts[:-1]:
            next_fd = os.open(comp, O_FLAGS_DIR, dir_fd=cur_fd)
            os.close(cur_fd)
            cur_fd = next_fd
        return cur_fd, parts[-1]
    except Exception as exc:
        os.close(cur_fd)
        fail(f"refus ouverture parent sans symlink pour {target_path}: {exc}", 66)
        raise


def verify_sha256_fd(fd: int, expected_sha: str, label: str) -> None:
    h = hashlib.sha256()
    while True:
        chunk = os.read(fd, 65536)
        if not chunk:
            break
        h.update(chunk)
    digest = h.hexdigest()
    if digest != expected_sha:
        fail(f"SHA-256 divergent sur {label}: réel={digest} attendu={expected_sha}", 67)


def inspect_tree_readonly(
    dir_fd: int,
    root_dev: int,
    scope: str,
    rel_prefix: str,
    expected_nodes: List[Tuple[str, bool, int, int]],
    require_single_link: bool,
) -> None:
    allow_top = TOP_LEVEL_ALLOWLISTS[scope]
    is_top = rel_prefix == ""

    with os.scandir(dir_fd) as it:
        entries = sorted(it, key=lambda e: e.name)

    for entry in entries:
        name = entry.name
        if name in (".", ".."):
            continue
        rel = f"{rel_prefix}/{name}" if rel_prefix else name

        if is_top and name not in allow_top:
            fail(f"entrée de premier niveau non authentifiée ({scope}): {rel}", 68)

        # Cas explicite postmaster.pid (non présent dans allowlist => déjà bloqué)
        st = os.stat(name, dir_fd=dir_fd, follow_symlinks=False)

        if stat.S_ISLNK(st.st_mode):
            fail(f"lien symbolique interdit détecté dans {scope}: {rel}", 69)

        if st.st_dev != root_dev:
            fail(f"point de montage ou périphérique différent détecté dans {scope}: {rel}", 70)

        if stat.S_ISDIR(st.st_mode):
            sub_fd = os.open(name, O_FLAGS_DIR, dir_fd=dir_fd)
            try:
                fst = os.fstat(sub_fd)
                if (fst.st_dev, fst.st_ino) != (st.st_dev, st.st_ino):
                    fail(f"substitution de répertoire détectée (TOCTOU) sur {rel}", 71)
                inspect_tree_readonly(sub_fd, root_dev, scope, rel, expected_nodes, require_single_link)
            finally:
                os.close(sub_fd)
            expected_nodes.append((rel, True, st.st_dev, st.st_ino))
        elif stat.S_ISREG(st.st_mode):
            if require_single_link and st.st_nlink != 1:
                fail(f"lien dur inattendu (nlink={st.st_nlink}) dans {scope}: {rel}", 72)
            expected_nodes.append((rel, False, st.st_dev, st.st_ino))
        else:
            fail(f"fichier spécial interdit (socket/FIFO/périphérique) dans {scope}: {rel}", 73)


def verify_pg_cluster_marker(cluster_fd: int) -> None:
    try:
        fd = os.open("PG_VERSION", O_FLAGS_FILE, dir_fd=cluster_fd)
    except OSError as exc:
        fail(f"PG_VERSION manquant ou symlink dans le cluster: {exc}", 74)
    try:
        content = os.read(fd, 64).decode("ascii", "strict").strip()
    finally:
        os.close(fd)
    if content != "18":
        fail(f"PG_VERSION inattendu dans le cluster (attendu '18', réel='{content}')", 74)


def remove_verified_nodes(root_fd: int, nodes: List[Tuple[str, bool, int, int]]) -> None:
    # nodes est déjà en post-ordre (enfants avant parents)
    for rel, is_dir, exp_dev, exp_ino in nodes:
        parts = rel.split("/")
        cur_fd = os.dup(root_fd)
        try:
            for comp in parts[:-1]:
                next_fd = os.open(comp, O_FLAGS_DIR, dir_fd=cur_fd)
                os.close(cur_fd)
                cur_fd = next_fd
            leaf = parts[-1]
            st = os.stat(leaf, dir_fd=cur_fd, follow_symlinks=False)
            if stat.S_ISLNK(st.st_mode):
                fail(f"substitution symlink avant suppression sur {rel}", 71)
            if (st.st_dev, st.st_ino) != (exp_dev, exp_ino):
                fail(f"substitution dev/ino avant suppression (TOCTOU) sur {rel}", 71)
            if is_dir:
                if not stat.S_ISDIR(st.st_mode):
                    fail(f"type modifié avant rmdir sur {rel}", 71)
                os.rmdir(leaf, dir_fd=cur_fd)
            else:
                if not stat.S_ISREG(st.st_mode):
                    fail(f"type modifié avant unlink sur {rel}", 71)
                os.unlink(leaf, dir_fd=cur_fd)
        finally:
            os.close(cur_fd)


def main() -> None:
    if len(sys.argv) != 5:
        fail("usage: 05_cleanup_guard.py <target_path> <meta> <scope> <expected_sha256_or_empty>", 2)

    target_path, meta_str, scope, expected_sha = sys.argv[1:5]
    exp_dev, exp_ino, exp_uid, exp_gid, exp_mode, exp_type = parse_meta(meta_str)

    if scope != "regular_file" and scope not in TOP_LEVEL_ALLOWLISTS:
        fail(f"périmètre inconnu refusé: {scope}", 64)

    parent_fd, leaf = open_parent_dirfd(target_path)
    try:
        st = os.stat(leaf, dir_fd=parent_fd, follow_symlinks=False)
        if stat.S_ISLNK(st.st_mode):
            fail(f"lien symbolique refusé sur {target_path}", 69)

        actual_mode = stat.S_IMODE(st.st_mode)
        if (st.st_dev, st.st_ino, st.st_uid, st.st_gid, actual_mode) != (
            exp_dev, exp_ino, exp_uid, exp_gid, exp_mode
        ):
            fail(
                f"provenance/métadonnées divergentes sur {target_path}: "
                f"réel={st.st_dev}:{st.st_ino}:{st.st_uid}:{st.st_gid}:{oct(actual_mode)} "
                f"attendu={exp_dev}:{exp_ino}:{exp_uid}:{exp_gid}:{oct(exp_mode)}",
                75,
            )

        if scope == "regular_file":
            if exp_type != "f" or not stat.S_ISREG(st.st_mode):
                fail(f"{target_path} n'est pas un fichier régulier attendu", 76)
            if st.st_nlink != 1:
                fail(f"lien dur refusé (nlink={st.st_nlink}) sur {target_path}", 72)
            fd = os.open(leaf, O_FLAGS_FILE, dir_fd=parent_fd)
            try:
                fst = os.fstat(fd)
                if (fst.st_dev, fst.st_ino) != (exp_dev, exp_ino):
                    fail(f"substitution TOCTOU entre stat et open sur {target_path}", 71)
                if expected_sha:
                    verify_sha256_fd(fd, expected_sha, target_path)
            finally:
                os.close(fd)
            os.unlink(leaf, dir_fd=parent_fd)
            print(f"CLEANUP_FILE_OK {target_path}")
            return

        # Suppression récursive de répertoire (2 passes strictes fail-closed)
        if exp_type != "d" or not stat.S_ISDIR(st.st_mode):
            fail(f"{target_path} n'est pas un répertoire attendu", 76)

        target_fd = os.open(leaf, O_FLAGS_DIR, dir_fd=parent_fd)
        try:
            fst = os.fstat(target_fd)
            if (fst.st_dev, fst.st_ino) != (exp_dev, exp_ino):
                fail(f"substitution TOCTOU de répertoire sur {target_path}", 71)

            if scope == "pg_cluster":
                verify_pg_cluster_marker(target_fd)

            nodes: List[Tuple[str, bool, int, int]] = []
            require_single_link = scope == "apt_isolated"
            inspect_tree_readonly(target_fd, fst.st_dev, scope, "", nodes, require_single_link)

            # Passe 2 : suppression uniquement si 100% de l'arbre a été authentifié en Passe 1
            remove_verified_nodes(target_fd, nodes)
        finally:
            os.close(target_fd)

        # Dernier contrôle avant rmdir de la racine
        post_st = os.stat(leaf, dir_fd=parent_fd, follow_symlinks=False)
        if (post_st.st_dev, post_st.st_ino) != (exp_dev, exp_ino):
            fail(f"substitution TOCTOU de la racine avant rmdir sur {target_path}", 71)
        os.rmdir(leaf, dir_fd=parent_fd)
        print(f"CLEANUP_DIR_OK {target_path} (scope={scope}, nodes={len(nodes)})")
    finally:
        os.close(parent_fd)


if __name__ == "__main__":
    main()
