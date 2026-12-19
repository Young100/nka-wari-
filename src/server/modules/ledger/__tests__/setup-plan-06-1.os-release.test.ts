/// <reference types="node" />
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const INSTALL_SCRIPT = path.join(REPO_ROOT, 'scripts/pg18_7_a2_2b_1/01_install_pg18_7.sh');

const VALID_DEBIAN_12 = [
  'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"',
  'NAME="Debian GNU/Linux"',
  'VERSION_ID="12"',
  'VERSION="12 (bookworm)"',
  'VERSION_CODENAME=bookworm',
  'ID=debian',
  '',
].join('\n');

function extractOsReleaseBlock(): string {
  const script = fs.readFileSync(INSTALL_SCRIPT, 'utf8');
  const start = script.indexOf('# BEGIN_OS_RELEASE_CHECK');
  const end = script.indexOf('# END_OS_RELEASE_CHECK');
  assert.ok(start >= 0 && end > start, 'Marqueurs BEGIN/END_OS_RELEASE_CHECK introuvables');
  return script.slice(start, end + '# END_OS_RELEASE_CHECK'.length);
}

function makeSandbox(): { root: string; etcDir: string; usrLibDir: string; cleanup: () => void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nkawari_osrel_test_'));
  const root = fs.realpathSync(base);
  const etcDir = path.join(root, 'etc');
  const usrLibDir = path.join(root, 'usr/lib');
  fs.mkdirSync(etcDir, { recursive: true });
  fs.mkdirSync(usrLibDir, { recursive: true });
  return {
    root,
    etcDir,
    usrLibDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function runExtractedBlock(sandboxRoot: string): { status: number | null; stdout: string; stderr: string } {
  const rawBlock = extractOsReleaseBlock();
  // Remplacement uniquement des deux chemins absolus système par le bac à sable isolé ;
  // OS_RELEASE_EXPECTED_LINK="../usr/lib/os-release" reste rigoureusement identique.
  const sandboxedBlock = rawBlock
    .replaceAll('OS_RELEASE_PATH="/etc/os-release"', `OS_RELEASE_PATH="${sandboxRoot}/etc/os-release"`)
    .replaceAll(
      'OS_RELEASE_EXPECTED_TARGET="/usr/lib/os-release"',
      `OS_RELEASE_EXPECTED_TARGET="${sandboxRoot}/usr/lib/os-release"`
    );

  const harness = [
    'set -euo pipefail',
    'die() { printf "DIE: %s\\n" "$1" >&2; exit 42; }',
    sandboxedBlock,
    'printf "ACCEPTED:%s:%s:%s:%s\\n" "$OS_ID" "$OS_VER" "$OS_CODE" "$OS_RELEASE_FILE"',
  ].join('\n');

  const res = spawnSync('bash', ['-c', harness], { encoding: 'utf8' });
  return { status: res.status, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
}

describe('Nka Wari — SETUP-PLAN-06.1 : tests isolés du précontrôle OS_RELEASE (cas A–M + bonus)', () => {
  it('Static check : bloc extrait sans eval/source et avec contrôle strict readlink + realpath -e', () => {
    const block = extractOsReleaseBlock();
    assert.equal(/\beval\b/.test(block), false);
    assert.equal(/\bsource\b/.test(block), false);
    assert.equal(/\.\s+\/etc\/os-release/.test(block), false);
    assert.match(block, /OS_RELEASE_EXPECTED_LINK="\.\.\/usr\/lib\/os-release"/);
    assert.match(block, /OS_RELEASE_EXPECTED_TARGET="\/usr\/lib\/os-release"/);
    assert.match(block, /readlink -- "\$OS_RELEASE_PATH"/);
    assert.match(block, /realpath -e -- "\$OS_RELEASE_PATH"/);
  });

  it('A. /etc/os-release lien relatif exact "../usr/lib/os-release" vers cible régulière => ACCEPT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.usrLibDir, 'os-release'), VALID_DEBIAN_12);
      fs.symlinkSync('../usr/lib/os-release', path.join(sb.etcDir, 'os-release'));
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `ACCEPTED:debian:12:bookworm:${sb.usrLibDir}/os-release`);
    } finally {
      sb.cleanup();
    }
  });

  it('B. /etc/os-release lien vers un autre fichier => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.usrLibDir, 'other-release'), VALID_DEBIAN_12);
      fs.symlinkSync('../usr/lib/other-release', path.join(sb.etcDir, 'os-release'));
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /non autorisé/);
    } finally {
      sb.cleanup();
    }
  });

  it('C. /etc/os-release lien cassé => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.symlinkSync('../usr/lib/does-not-exist', path.join(sb.etcDir, 'os-release'));
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /non autorisé/);
    } finally {
      sb.cleanup();
    }
  });

  it('D. /etc/os-release lien absolu vers /usr/lib/os-release => REJECT', () => {
    const sb = makeSandbox();
    try {
      const target = path.join(sb.usrLibDir, 'os-release');
      fs.writeFileSync(target, VALID_DEBIAN_12);
      fs.symlinkSync(target, path.join(sb.etcDir, 'os-release'));
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /non autorisé/);
    } finally {
      sb.cleanup();
    }
  });

  it('E. /etc/os-release fichier régulier valide Debian 12 => ACCEPT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.etcDir, 'os-release'), VALID_DEBIAN_12);
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `ACCEPTED:debian:12:bookworm:${sb.etcDir}/os-release`);
    } finally {
      sb.cleanup();
    }
  });

  it('F. /etc/os-release absent => REJECT', () => {
    const sb = makeSandbox();
    try {
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /absent/);
    } finally {
      sb.cleanup();
    }
  });

  it('G. /etc/os-release est un répertoire => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.mkdirSync(path.join(sb.etcDir, 'os-release'));
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /n'est pas un fichier régulier/);
    } finally {
      sb.cleanup();
    }
  });

  it('H. /usr/lib/os-release absent (lien relatif exact) => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.symlinkSync('../usr/lib/os-release', path.join(sb.etcDir, 'os-release'));
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /introuvable ou lien cassé/);
    } finally {
      sb.cleanup();
    }
  });

  it('I. La cible /usr/lib/os-release est elle-même un lien symbolique => REJECT', () => {
    const sb = makeSandbox();
    try {
      const realAlt = path.join(sb.root, 'real_alt');
      fs.writeFileSync(realAlt, VALID_DEBIAN_12);
      fs.symlinkSync(realAlt, path.join(sb.usrLibDir, 'os-release'));
      fs.symlinkSync('../usr/lib/os-release', path.join(sb.etcDir, 'os-release'));
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /ne doit pas être un lien symbolique/);
    } finally {
      sb.cleanup();
    }
  });

  it('J1. Champ ID absent => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.etcDir, 'os-release'), 'VERSION_ID="12"\nVERSION_CODENAME=bookworm\n');
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /champ ID absent, dupliqué ou ambigu/);
    } finally {
      sb.cleanup();
    }
  });

  it('J2. Champ ID dupliqué => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.etcDir, 'os-release'), VALID_DEBIAN_12 + 'ID=debian\n');
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /champ ID absent, dupliqué ou ambigu/);
    } finally {
      sb.cleanup();
    }
  });

  it('K1. Champ VERSION_ID absent => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.etcDir, 'os-release'), 'ID=debian\nVERSION_CODENAME=bookworm\n');
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /champ VERSION_ID absent, dupliqué ou ambigu/);
    } finally {
      sb.cleanup();
    }
  });

  it('K2. Champ VERSION_ID dupliqué => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.etcDir, 'os-release'), VALID_DEBIAN_12 + 'VERSION_ID="12"\n');
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /champ VERSION_ID absent, dupliqué ou ambigu/);
    } finally {
      sb.cleanup();
    }
  });

  it('L1. Champ VERSION_CODENAME absent => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.etcDir, 'os-release'), 'ID=debian\nVERSION_ID="12"\n');
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /champ VERSION_CODENAME absent, dupliqué ou ambigu/);
    } finally {
      sb.cleanup();
    }
  });

  it('L2. Champ VERSION_CODENAME dupliqué => REJECT', () => {
    const sb = makeSandbox();
    try {
      fs.writeFileSync(path.join(sb.etcDir, 'os-release'), VALID_DEBIAN_12 + 'VERSION_CODENAME=trixie\n');
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /champ VERSION_CODENAME absent, dupliqué ou ambigu/);
    } finally {
      sb.cleanup();
    }
  });

  it('M. Système non Debian 12 Bookworm (Ubuntu 22.04 Jammy / Debian 11 / Debian 13) => REJECT', () => {
    for (const content of [
      'ID=ubuntu\nVERSION_ID="22.04"\nVERSION_CODENAME=jammy\n',
      'ID=debian\nVERSION_ID="11"\nVERSION_CODENAME=bullseye\n',
      'ID=debian\nVERSION_ID="13"\nVERSION_CODENAME=trixie\n',
    ]) {
      const sb = makeSandbox();
      try {
        fs.writeFileSync(path.join(sb.etcDir, 'os-release'), content);
        const r = runExtractedBlock(sb.root);
        assert.equal(r.status, 42);
        assert.match(r.stderr, /distribution non conforme/);
      } finally {
        sb.cleanup();
      }
    }
  });

  it('Bonus N. Valeurs vides, guillemets non fermés, métacaractères shell et doublon indenté => REJECT', () => {
    for (const content of [
      'ID=""\nVERSION_ID="12"\nVERSION_CODENAME=bookworm\n',
      'ID="debian\nVERSION_ID="12"\nVERSION_CODENAME=bookworm\n',
      'ID="debian;id"\nVERSION_ID="12"\nVERSION_CODENAME=bookworm\n',
      'ID=debian\n  ID=ubuntu\nVERSION_ID="12"\nVERSION_CODENAME=bookworm\n',
    ]) {
      const sb = makeSandbox();
      try {
        fs.writeFileSync(path.join(sb.etcDir, 'os-release'), content);
        const r = runExtractedBlock(sb.root);
        assert.equal(r.status, 42);
      } finally {
        sb.cleanup();
      }
    }
  });

  it('Bonus O. /etc/os-release fichier spécial (FIFO) => REJECT', () => {
    const sb = makeSandbox();
    try {
      const mk = spawnSync('mkfifo', [path.join(sb.etcDir, 'os-release')]);
      assert.equal(mk.status, 0);
      const r = runExtractedBlock(sb.root);
      assert.equal(r.status, 42);
      assert.match(r.stderr, /n'est pas un fichier régulier/);
    } finally {
      sb.cleanup();
    }
  });
});
