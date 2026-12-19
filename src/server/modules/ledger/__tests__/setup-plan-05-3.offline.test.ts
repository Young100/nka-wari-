/// <reference types="node" />
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const GUARD_SH = path.join(REPO_ROOT, 'scripts/pg18_7_a2_2b_1/03_lib_migration_guard.sh');
const CLEANUP_PY = path.join(REPO_ROOT, 'scripts/pg18_7_a2_2b_1/05_cleanup_guard.py');

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fileMeta(targetPath: string, typeCode: 'f' | 'd'): string {
  const st = fs.lstatSync(targetPath);
  const mode = (st.mode & 0o7777).toString(8);
  return `${st.dev}:${st.ino}:${st.uid}:${st.gid}:${mode}:${typeCode}`;
}

function runBash(script: string) {
  return spawnSync('bash', ['-c', script], { encoding: 'utf8' });
}

function runBashAsync(script: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', script]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function sha256File(targetPath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(targetPath)).digest('hex');
}

describe('Nka Wari — SETUP-PLAN-05.3 : tests hors ligne (Lots A, B, C)', () => {
  describe('Lot A — Verrouillage flock exclusif et réconciliation (fixtures /tmp)', () => {
    it('1. Deux runners concurrents : exactement un obtient le verrou, le second est refusé (73)', async () => {
      const dir = makeTempDir('nkawari_lock_race_');
      try {
        const lockFile = path.join(dir, 'migrations.lock');
        const cmd = `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; sleep 0.4; echo WINNER`;
        const [r1, r2] = await Promise.all([runBashAsync(cmd), runBashAsync(cmd)]);
        const codes = [r1.code, r2.code].sort((a, b) => (a ?? 99) - (b ?? 99));
        assert.deepEqual(codes, [0, 73], `Codes inattendus: r1=${r1.code} (${r1.stderr}) r2=${r2.code} (${r2.stderr})`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('2. Verrou déjà détenu : un second processus est refusé proprement sans attente (73)', async () => {
      const dir = makeTempDir('nkawari_lock_held_');
      try {
        const lockFile = path.join(dir, 'migrations.lock');
        const holder = spawn('bash', [
          '-c',
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; echo READY; sleep 2`,
        ]);
        await new Promise<void>((resolve, reject) => {
          holder.stdout.on('data', (chunk) => {
            if (chunk.toString().includes('READY')) resolve();
          });
          holder.on('error', reject);
        });
        try {
          const contender = runBash(
            `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0`
          );
          assert.equal(contender.status, 73);
          assert.match(contender.stderr, /déjà détenu/i);
        } finally {
          holder.kill('SIGTERM');
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('3. Interruption brutale avant SQL (INTENT non clôturé) => refus de reprise (74)', () => {
      const dir = makeTempDir('nkawari_intent_');
      try {
        const lockFile = path.join(dir, 'migrations.lock');
        const stateFile = path.join(dir, 'steps.state');
        fs.writeFileSync(
          stateFile,
          `STEP_3_PHASE1_001|TX_MIGRATION|INTENT|${SHA_A}|2026-12-19T10:00:00Z|before_psql\n`,
          { mode: 0o600 }
        );
        const res = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; check_global_journal_clean "${stateFile}" 0`
        );
        assert.equal(res.status, 74);
        assert.match(res.stderr, /INTENT non clôturé/i);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('4. Interruption après validation SQL mais avant écriture journal (journal=NONE, db=APPLIED) => AMBIGUOUS + refus (74)', () => {
      const dir = makeTempDir('nkawari_after_commit_');
      try {
        const lockFile = path.join(dir, 'migrations.lock');
        const stateFile = path.join(dir, 'steps.state');
        fs.writeFileSync(stateFile, '', { mode: 0o600 });
        const res = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; reconcile_step_before_run "${stateFile}" "STEP_3_PHASE1_001" "TX_MIGRATION" "${SHA_A}" "APPLIED" "NONE" "1"`
        );
        assert.equal(res.status, 74);
        assert.match(res.stderr, /absente du journal local/i);
        assert.match(fs.readFileSync(stateFile, 'utf8'), /\|AMBIGUOUS\|/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('5. État journal/SQL divergent (journal=COMMITTED, db=NOT_APPLIED) => AMBIGUOUS + refus (74)', () => {
      const dir = makeTempDir('nkawari_diverge_');
      try {
        const lockFile = path.join(dir, 'migrations.lock');
        const stateFile = path.join(dir, 'steps.state');
        fs.writeFileSync(
          stateFile,
          `STEP_5_PHASE2_002|TX_MIGRATION|COMMITTED|${SHA_A}|2026-12-19T10:00:00Z|postcondition_applied\n`,
          { mode: 0o600 }
        );
        const res = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; reconcile_step_before_run "${stateFile}" "STEP_5_PHASE2_002" "TX_MIGRATION" "${SHA_A}" "NOT_APPLIED" "${SHA_A}" "1"`
        );
        assert.equal(res.status, 74);
        assert.match(res.stderr, /divergence critique/i);
        assert.match(fs.readFileSync(stateFile, 'utf8'), /\|AMBIGUOUS\|/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('6. Empreinte SQL modifiée (locale != journal ou locale != marqueur DB) => refus (75)', () => {
      const dir = makeTempDir('nkawari_hash_');
      try {
        const lockFile = path.join(dir, 'migrations.lock');
        const stateFile = path.join(dir, 'steps.state');
        fs.writeFileSync(
          stateFile,
          `STEP_7_IDEMP_004|TX_MIGRATION|COMMITTED|${SHA_A}|2026-12-19T10:00:00Z|postcondition_applied\n`,
          { mode: 0o600 }
        );
        const rJournal = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; reconcile_step_before_run "${stateFile}" "STEP_7_IDEMP_004" "TX_MIGRATION" "${SHA_B}" "APPLIED" "${SHA_A}" "1"`
        );
        assert.equal(rJournal.status, 75);

        const rDb = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; reconcile_step_before_run "${stateFile}" "STEP_8_ERRALIGN_005" "TX_MIGRATION" "${SHA_B}" "APPLIED" "${SHA_A}" "1"`
        );
        assert.equal(rDb.status, 75);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('7. Reprise après état ambigu (même avec --resume) => refus (74), et SKIP autorisé uniquement si prouvé cohérent', () => {
      const dir = makeTempDir('nkawari_resume_');
      try {
        const lockFile = path.join(dir, 'migrations.lock');
        const stateFile = path.join(dir, 'steps.state');
        fs.writeFileSync(
          stateFile,
          `STEP_3_PHASE1_001|TX_MIGRATION|AMBIGUOUS|${SHA_A}|2026-12-19T10:00:00Z|db_applied_without_journal\n`,
          { mode: 0o600 }
        );
        const rAmbig = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; check_global_journal_clean "${stateFile}" 0`
        );
        assert.equal(rAmbig.status, 74);

        // Cas sain : COMMITTED + APPLIED + SHA identique => SKIP (code 10) avec resume=1, refus (76) avec resume=0
        const okState = path.join(dir, 'ok.state');
        fs.writeFileSync(
          okState,
          `STEP_3_PHASE1_001|TX_MIGRATION|COMMITTED|${SHA_A}|2026-12-19T10:00:00Z|postcondition_applied\nSTEP_2_PREFLIGHT_P0|READONLY_PREFLIGHT|PREFLIGHT_PASS|${SHA_B}|2026-12-19T10:00:00Z|preflight_exit_0\n`,
          { mode: 0o600 }
        );
        const rSkip = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; reconcile_step_before_run "${okState}" "STEP_3_PHASE1_001" "TX_MIGRATION" "${SHA_A}" "APPLIED" "${SHA_A}" "1"`
        );
        assert.equal(rSkip.status, 10);

        const rNoResume = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; reconcile_step_before_run "${okState}" "STEP_3_PHASE1_001" "TX_MIGRATION" "${SHA_A}" "APPLIED" "${SHA_A}" "0"`
        );
        assert.equal(rNoResume.status, 76);

        const rPreSkip = runBash(
          `set -euo pipefail; source "${GUARD_SH}"; acquire_exclusive_migration_lock "${lockFile}" 0; reconcile_step_before_run "${okState}" "STEP_2_PREFLIGHT_P0" "READONLY_PREFLIGHT" "${SHA_B}" "NOT_APPLIED" "${SHA_B}" "1"`
        );
        assert.equal(rPreSkip.status, 10);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('Lot B — Audit statique des rôles dans 006_compensation_lock_security_definer.sql', () => {
    it('vérifie les 5 attributs de ai_studio_admin et ai_studio_app_user, les rôles prédéfinis PG 18, SET/INHERIT/ADMIN OPTION et la propriété', () => {
      const raw = fs.readFileSync(
        path.join(REPO_ROOT, 'src/db/sql/a2_2b_1/006_compensation_lock_security_definer.sql'),
        'utf8'
      );
      const code = raw
        .split('\n')
        .map((l) => l.replace(/--.*$/, ''))
        .join('\n');

      // Vérifications sur ai_studio_admin
      assert.match(code, /v_admin_role\.rolsuper/);
      assert.match(code, /v_admin_role\.rolcreatedb/);
      assert.match(code, /v_admin_role\.rolcreaterole/);
      assert.match(code, /v_admin_role\.rolreplication/);
      assert.match(code, /v_admin_role\.rolbypassrls/);
      assert.match(code, /WITH RECURSIVE admin_role_tree AS/i);

      // Rôles interdits supplémentaires demandés
      for (const role of [
        'pg_monitor',
        'pg_read_all_settings',
        'pg_read_all_stats',
        'pg_stat_scan_tables',
      ]) {
        assert.ok(code.includes(`'${role}'`), `Rôle interdit manquant dans 006: ${role}`);
      }

      // Options d'appartenance PG 18 + SET ROLE / USAGE / MEMBER + interdiction ownership
      assert.match(code, /m\.admin_option\s+OR\s+m\.inherit_option\s+OR\s+m\.set_option/i);
      assert.match(code, /m\.grantor\s*=\s*v_app_role\.oid/i);
      assert.match(code, /pg_has_role\(v_app_role\.oid,\s*v_admin_role\.oid,\s*'SET'\)/i);
      assert.match(code, /pg_has_role\(v_app_role\.oid,\s*v_admin_role\.oid,\s*'USAGE'\)/i);
      assert.match(code, /pg_has_role\(v_app_role\.oid,\s*v_admin_role\.oid,\s*'MEMBER'\)/i);
      assert.match(code, /c\.relowner\s*=\s*v_app_role\.oid/i);

      // Préservation SECURITY DEFINER, search_path, ACL et zéro UPDATE/DELETE/TRUNCATE
      assert.match(code, /VOLATILE\s+SECURITY DEFINER/i);
      assert.match(code, /SET search_path = pg_catalog, pg_temp/i);
      assert.match(code, /OWNER TO ai_studio_admin/i);
      assert.match(code, /pg_catalog\.aclexplode/i);
      assert.equal(
        /GRANT\s+[^;]*\b(UPDATE|DELETE|TRUNCATE|REFERENCES|TRIGGER|ALL)\b[^;]*ON\s+(?:TABLE\s+)?public\.transactions\b/i.test(
          code
        ),
        false
      );
    });
  });

  describe('Lot C — Nettoyage récursif fail-closed (05_cleanup_guard.py)', () => {
    it('refuse symlink interne, entrée inconnue, socket résiduel, PG_VERSION invalide, SHA divergent et hardlink — sans toucher les fichiers externes', () => {
      const fixtureBase = fs.existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir();
      const root = fs.mkdtempSync(path.join(fixtureBase, 'nkawari_cleanup_test_'));
      try {
        const externalSecret = path.join(root, 'external_preserve.txt');
        fs.writeFileSync(externalSecret, 'DO_NOT_DELETE');

        // 1. Symlink interne dans apt_isolated => refus (69) et externalSecret intact
        const aptBadSym = path.join(root, 'apt_sym');
        fs.mkdirSync(path.join(aptBadSym, 'lists'), { recursive: true, mode: 0o700 });
        fs.symlinkSync(externalSecret, path.join(aptBadSym, 'lists', 'escape'));
        const rSym = spawnSync('python3', [CLEANUP_PY, aptBadSym, fileMeta(aptBadSym, 'd'), 'apt_isolated', ''], { encoding: 'utf8' });
        assert.equal(rSym.status, 69);
        assert.equal(fs.existsSync(externalSecret), true);
        assert.equal(fs.existsSync(aptBadSym), true);

        // 2. Entrée inconnue dans pg_cluster (ex: postmaster.pid ou fichier étranger) => refus (68)
        const clusterBad = path.join(root, 'cluster_unknown');
        fs.mkdirSync(clusterBad, { mode: 0o700 });
        fs.writeFileSync(path.join(clusterBad, 'PG_VERSION'), '18\n');
        fs.writeFileSync(path.join(clusterBad, 'foreign_file.bin'), 'x');
        const rUnk = spawnSync('python3', [CLEANUP_PY, clusterBad, fileMeta(clusterBad, 'd'), 'pg_cluster', ''], { encoding: 'utf8' });
        assert.equal(rUnk.status, 68);
        assert.equal(fs.existsSync(path.join(clusterBad, 'foreign_file.bin')), true);

        // 3. PG_VERSION != 18 => refus (74)
        const clusterVer = path.join(root, 'cluster_ver');
        fs.mkdirSync(clusterVer, { mode: 0o700 });
        fs.writeFileSync(path.join(clusterVer, 'PG_VERSION'), '17\n');
        const rVer = spawnSync('python3', [CLEANUP_PY, clusterVer, fileMeta(clusterVer, 'd'), 'pg_cluster', ''], { encoding: 'utf8' });
        assert.equal(rVer.status, 74);

        // 4. pg_socket non vide => refus (68)
        const sockDir = path.join(root, 'sock_nonempty');
        fs.mkdirSync(sockDir, { mode: 0o775 });
        fs.writeFileSync(path.join(sockDir, '.s.PGSQL.5432.lock'), '123');
        const rSock = spawnSync('python3', [CLEANUP_PY, sockDir, fileMeta(sockDir, 'd'), 'pg_socket', ''], { encoding: 'utf8' });
        assert.equal(rSock.status, 68);

        // 5. Fichier régulier avec SHA-256 divergent => refus (67)
        const fSha = path.join(root, 'conf.txt');
        fs.writeFileSync(fSha, 'modified', { mode: 0o600 });
        const rSha = spawnSync('python3', [CLEANUP_PY, fSha, fileMeta(fSha, 'f'), 'regular_file', '0'.repeat(64)], { encoding: 'utf8' });
        assert.equal(rSha.status, 67);
        assert.equal(fs.existsSync(fSha), true);

        // 6. Hardlink dans apt_isolated => refus (72)
        const aptHl = path.join(root, 'apt_hl');
        fs.mkdirSync(path.join(aptHl, 'lists'), { recursive: true, mode: 0o700 });
        fs.linkSync(externalSecret, path.join(aptHl, 'lists', 'hardlink'));
        const rHl = spawnSync('python3', [CLEANUP_PY, aptHl, fileMeta(aptHl, 'd'), 'apt_isolated', ''], { encoding: 'utf8' });
        assert.equal(rHl.status, 72);
        assert.equal(fs.existsSync(externalSecret), true);

        // 7. Cas nominaux : pg_cluster authentifié, pg_socket vide et fichier avec bon SHA-256 => supprimés proprement
        const clusterOk = path.join(root, 'cluster_ok');
        fs.mkdirSync(path.join(clusterOk, 'base'), { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(clusterOk, 'PG_VERSION'), '18\n');
        fs.writeFileSync(path.join(clusterOk, 'base', 'dat1'), 'ok');
        const rOkCluster = spawnSync('python3', [CLEANUP_PY, clusterOk, fileMeta(clusterOk, 'd'), 'pg_cluster', ''], { encoding: 'utf8' });
        assert.equal(rOkCluster.status, 0, rOkCluster.stderr);
        assert.equal(fs.existsSync(clusterOk), false);

        const sockOk = path.join(root, 'sock_ok');
        fs.mkdirSync(sockOk, { mode: 0o775 });
        const rOkSock = spawnSync('python3', [CLEANUP_PY, sockOk, fileMeta(sockOk, 'd'), 'pg_socket', ''], { encoding: 'utf8' });
        assert.equal(rOkSock.status, 0, rOkSock.stderr);
        assert.equal(fs.existsSync(sockOk), false);

        const rOkFile = spawnSync('python3', [CLEANUP_PY, fSha, fileMeta(fSha, 'f'), 'regular_file', sha256File(fSha)], { encoding: 'utf8' });
        assert.equal(rOkFile.status, 0, rOkFile.stderr);
        assert.equal(fs.existsSync(fSha), false);

        // Le fichier externe hors périmètre est rigoureusement intact
        assert.equal(fs.readFileSync(externalSecret, 'utf8'), 'DO_NOT_DELETE');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('refuse en mode fail-closed (exit 70) toute divergence st_dev entre répertoire et fichier (ex. overlayfs /tmp)', () => {
      const root = makeTempDir('nkawari_overlay_xdev_');
      try {
        const dir = path.join(root, 'cluster_xdev');
        fs.mkdirSync(dir, { mode: 0o700 });
        const pgVer = path.join(dir, 'PG_VERSION');
        fs.writeFileSync(pgVer, '18\n');
        const dirDev = fs.lstatSync(dir).dev;
        const fileDev = fs.lstatSync(pgVer).dev;
        if (dirDev !== fileDev) {
          const r = spawnSync('python3', [CLEANUP_PY, dir, fileMeta(dir, 'd'), 'pg_cluster', ''], { encoding: 'utf8' });
          assert.equal(r.status, 70, `Attendu exit 70 sur divergence st_dev (${dirDev} != ${fileDev}), reçu ${r.status}`);
          assert.equal(fs.existsSync(pgVer), true);
          assert.match(r.stderr, /périphérique différent/);
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
