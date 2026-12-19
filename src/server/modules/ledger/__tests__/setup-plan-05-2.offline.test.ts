/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertSafeTestEnvironment,
  UnsafeTestDatabaseError,
} from './disposable-test-db.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripSqlComments(sqlText: string): string {
  return sqlText
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

describe('Nka Wari — SETUP-PLAN-05.2 : vérifications hors ligne (Lots A–E)', () => {
  it('Lot A : 006_compensation_lock_security_definer.sql applique tous les pré/post-contrôles de sécurité et la projection exacte de 16 colonnes', () => {
    const raw = readRepoFile('src/db/sql/a2_2b_1/006_compensation_lock_security_definer.sql');
    const code = stripSqlComments(raw);
    const service = readRepoFile('src/server/modules/ledger/ledger.service.ts');
    const readme = readRepoFile('src/db/sql/a2_2b_1/README.md');

    // Attributs de rôle ai_studio_app_user
    for (const attr of [
      'rolsuper',
      'rolcreatedb',
      'rolcreaterole',
      'rolreplication',
      'rolbypassrls',
    ]) {
      assert.ok(code.includes(attr), `Attribut manquant dans 006 : ${attr}`);
    }

    // Appartenances récursives, schémas, RLS, propriété et ACL
    assert.match(code, /WITH RECURSIVE role_tree AS/i);
    assert.match(code, /pg_catalog\.pg_auth_members/i);
    assert.match(code, /has_schema_privilege\('ai_studio_app_user',\s*'public',\s*'CREATE'\)/i);
    assert.match(code, /has_schema_privilege\('ai_studio_app_user',\s*'nkawari_internal',\s*'USAGE'\)/i);
    assert.match(code, /relrowsecurity/i);
    assert.match(code, /relforcerowsecurity/i);
    assert.match(code, /pg_catalog\.pg_policies/i);
    assert.match(code, /has_table_privilege\('ai_studio_admin',\s*v_tx_oid,\s*'UPDATE'\)/i);
    assert.match(code, /VOLATILE\s+SECURITY DEFINER/i);
    assert.match(code, /SET search_path = pg_catalog, pg_temp/i);
    assert.match(code, /pg_catalog\.aclexplode/i);
    assert.match(code, /pg_catalog\.pg_get_function_result/i);
    assert.match(code, /pg_catalog\.format_type\(a\.atttypid,\s*a\.atttypmod\)/i);

    // Aucun GRANT de droit d'écriture/suppression/truncation sur public.transactions
    assert.equal(
      /GRANT\s+[^;]*\b(UPDATE|DELETE|TRUNCATE|INSERT|REFERENCES|TRIGGER|ALL)\b[^;]*ON\s+(?:TABLE\s+)?public\.transactions\b/i.test(
        code
      ),
      false
    );

    // Vérification exacte des 16 colonnes entre 006 et ledger.service.ts
    const expectedCols = [
      'id',
      'account_id',
      'space_type',
      'scope_id',
      'personal_space_id',
      'business_space_id',
      'activity_id',
      'direction',
      'entry_kind',
      'amount',
      'currency',
      'label',
      'status',
      'transfer_id',
      'transfer_group_id',
      'reversal_of_id',
    ];
    assert.ok(
      service.includes(
        `SELECT ${expectedCols.join(', ')} FROM public.fn_lock_transaction_for_compensation(`
      ),
      'La projection SQL de ledger.service.ts ne correspond pas exactement aux 16 colonnes de 006'
    );
    assert.ok(
      code.includes(`TABLE(id integer, account_id integer, space_type text, scope_id integer, personal_space_id integer, business_space_id integer, activity_id integer, direction text, entry_kind text, amount numeric, currency text, label text, status text, transfer_id integer, transfer_group_id uuid, reversal_of_id integer)`),
      'Signature TABLE(...) post-contrôle incohérente dans 006'
    );
    assert.ok(readme.includes('006_compensation_lock_security_definer.sql'));
    assert.ok(readme.includes('drizzle/0001 → 000 → 001 → 000 → 002 → 000 → 004 → 005 → 006'));
  });

  it('Lot B : 01_install_pg18_7.sh isole réellement listes, caches, sources, conf, preferences et keyring dans APT_ISOLATED_DIR', () => {
    const script = readRepoFile('scripts/pg18_7_a2_2b_1/01_install_pg18_7.sh');

    assert.match(script, /Dir::Etc::sourcelist "\$\{APT_SOURCES_LIST_EMPTY\}"/);
    assert.match(script, /Dir::Etc::sourceparts "\$\{APT_SOURCES_PARTS_DIR\}"/);
    assert.match(script, /Dir::Etc::parts "\$\{APT_CONF_DIR\}"/);
    assert.match(script, /Dir::Etc::preferencesparts "\$\{APT_PREFS_DIR\}"/);
    assert.match(script, /Dir::State::lists "\$\{APT_LISTS_DIR\}"/);
    assert.match(script, /Dir::Cache "\$\{APT_CACHE_DIR\}"/);
    assert.match(script, /Dir::Cache::archives "\$\{APT_ARCHIVES_DIR\}"/);
    assert.match(script, /apt-get -c "\$APT_CONF_FILE" update/);
    assert.match(script, /apt-get -c "\$APT_CONF_FILE" \\\s+install -y --no-install-recommends/);
    assert.match(script, /SYSTEM_DEBIAN_SOURCES="\/etc\/apt\/sources\.list\.d\/debian\.sources"/);
    assert.match(script, /OS_CODE.*bookworm/);
    assert.match(script, /DPKG_ARCH.*amd64/);
    assert.match(script, /s\.bind\(\("127\.0\.0\.1", 5432\)\)/);
    assert.match(script, /GLOBAL_SOURCES_SHA_BEFORE/);
    assert.match(script, /GLOBAL_DEBIAN_SHA_BEFORE/);

    // Ne doit jamais écrire dans /etc/apt/sources.list* ou /usr/share/keyrings ou policy-rc.d
    assert.equal(/>\s*\/etc\/apt\//.test(script), false);
    assert.equal(/>\s*\/usr\/sbin\/policy-rc\.d/.test(script), false);
    assert.equal(/>\s*\/usr\/share\/keyrings\//.test(script), false);
  });

  it('Lot C : 05_cleanup_verified.sh et .sql utilisent une liste blanche constante, O_NOFOLLOW/dir_fd anti-TOCTOU et aucune désinstallation auto', () => {
    const sh = readRepoFile('scripts/pg18_7_a2_2b_1/05_cleanup_verified.sh');
    const py = readRepoFile('scripts/pg18_7_a2_2b_1/05_cleanup_guard.py');
    const sqlRaw = readRepoFile('scripts/pg18_7_a2_2b_1/05_cleanup_verified.sql');
    const sqlCode = stripSqlComments(sqlRaw);

    assert.match(sh, /05_cleanup_guard\.py/);
    assert.match(py, /O_NOFOLLOW/);
    assert.match(py, /O_DIRECTORY/);
    assert.match(py, /dir_fd=cur_fd/);
    assert.match(py, /follow_symlinks=False/);
    assert.match(sh, /assert_no_pg_processes_for_cluster/);
    assert.match(sh, /POLICY_SHA_NOW/);
    assert.equal(/apt-get\s+(remove|purge|autoremove)/i.test(sh), false);
    assert.equal(/rm\s+-rf\s+"\$/.test(sh), false);

    assert.equal(
      /\bDROP\s+(?:DATABASE|ROLE|TABLE|INDEX|FUNCTION|TRIGGER|CONSTRAINT)\s+IF\s+EXISTS\b/i.test(
        sqlCode
      ),
      false
    );
    assert.equal(/\bCASCADE\b/i.test(sqlCode), false);
    assert.equal(/\b1\/0\b/.test(sqlCode), false);
    assert.equal((sqlCode.match(/pg_control_system\(\)/g) ?? []).length >= 3, true);
  });

  it('Lot D : TEST_ONLY_RECONSTRUCTED_BASELINE.sql est explicitement non certifié, sans uq_transactions_reversal_of_id ni UPDATE/DELETE sur transactions', () => {
    const raw = readRepoFile('scripts/pg18_7_a2_2b_1/TEST_ONLY_RECONSTRUCTED_BASELINE.sql');
    const code = stripSqlComments(raw);

    assert.ok(raw.includes('TEST_ONLY_RECONSTRUCTED_BASELINE'));
    assert.ok(raw.includes("N'EST PAS UNE BASELINE HISTORIQUE CERTIFIÉE"));
    for (const tbl of [
      'users',
      'personal_spaces',
      'business_spaces',
      'activities',
      'financial_accounts',
      'transactions',
    ]) {
      assert.match(code, new RegExp(`CREATE TABLE public\\.${tbl}\\b`));
    }
    assert.equal(/uq_transactions_reversal_of_id/.test(code), false);
    assert.equal(
      /GRANT\s+[^;]*\b(UPDATE|DELETE|TRUNCATE)\b[^;]*ON\s+(?:TABLE\s+)?public\.transactions\b/i.test(
        code
      ),
      false
    );
    assert.match(code, /GRANT SELECT, INSERT ON TABLE public\.transactions TO ai_studio_app_user;/);
  });

  it('Lot E : 03_run_migrations.sh suit exactement les 9 étapes avec anti-double-exécution et disposable-test-db.ts refuse PG* et hôtes non locaux', () => {
    const mig = readRepoFile('scripts/pg18_7_a2_2b_1/03_run_migrations.sh');
    const expectedSteps = [
      'STEP_1_DRIZZLE_0001',
      'STEP_2_PREFLIGHT_P0',
      'STEP_3_PHASE1_001',
      'STEP_4_PREFLIGHT_P1',
      'STEP_5_PHASE2_002',
      'STEP_6_PREFLIGHT_P2',
      'STEP_7_IDEMP_004',
      'STEP_8_ERRALIGN_005',
      'STEP_9_COMPLOCK_006',
    ];
    let lastPos = -1;
    for (const step of expectedSteps) {
      const pos = mig.indexOf(`run_step_guarded "${step}"`);
      assert.ok(pos > lastPos, `Étape absente ou désordonnée : ${step}`);
      lastPos = pos;
    }
    assert.match(mig, /refuse_ambient_pg_env/);
    assert.match(mig, /acquire_exclusive_migration_lock/);
    assert.match(mig, /check_global_journal_clean/);
    assert.match(mig, /verify_target_identity/);
    assert.match(mig, /STEPS_STATE_FILE/);

    // Tests unitaires des nouveaux garde-fous de disposable-test-db.ts
    const safeEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      SQL_HOST: '127.0.0.1',
      SQL_PORT: '5432',
      SQL_DB_NAME: 'nkawari_pg18_test_abcdef012345',
    };
    assert.doesNotThrow(() => assertSafeTestEnvironment(safeEnv));
    assert.doesNotThrow(() =>
      assertSafeTestEnvironment({ ...safeEnv, SQL_HOST: 'localhost' })
    );

    for (const badHost of ['192.168.1.10', 'db.internal', 'example.com']) {
      assert.throws(
        () => assertSafeTestEnvironment({ ...safeEnv, SQL_HOST: badHost }),
        UnsafeTestDatabaseError
      );
    }
    assert.throws(
      () => assertSafeTestEnvironment({ ...safeEnv, SQL_PORT: '5433' }),
      UnsafeTestDatabaseError
    );
    for (const pgVar of [
      'PGHOST',
      'PGHOSTADDR',
      'PGPORT',
      'PGDATABASE',
      'PGUSER',
      'PGPASSWORD',
      'PGPASSFILE',
      'PGSERVICE',
      'PGSERVICEFILE',
      'PGSYSCONFDIR',
      'PGOPTIONS',
      'PGSSLMODE',
    ]) {
      assert.throws(
        () => assertSafeTestEnvironment({ ...safeEnv, [pgVar]: 'override' }),
        UnsafeTestDatabaseError,
        `${pgVar} devait être refusé`
      );
    }
  });
});
