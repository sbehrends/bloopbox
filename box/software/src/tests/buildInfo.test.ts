import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  INSTALL_ROOT,
  parseReleaseEnv,
  readBuildInfo,
  readCheckoutCommit,
} from '../system/buildInfo.ts';
import { describeBuildDetails, describeVersion } from '../../public/admin/buildFooter.ts';
import { startApi, type Harness } from './support/apiHarness.ts';

/** The release the admin panel's footer names: package.json plus the Dockerfile's release.env. */

const SHA256 = '0123456789abcdef'.repeat(4);
const COMMIT = 'abc1234def5678abc1234def5678abc1234def56';
let dir: string | null = null;
let api: Harness | null = null;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
  await api?.close();
  api = null;
});

async function installRoot(files: Record<string, string>): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'bloopbox-build-'));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
}

describe('release.env', () => {
  it('reads the quoted assignments the Dockerfile writes, and nothing else', () => {
    const env = parseReleaseEnv(
      [
        '# Written by packaging/Dockerfile.release.',
        "APP_VERSION='1.1.0'",
        "TARGET_OS='Raspberry Pi OS (trixie)'",
        'GIT_SHA=$(rm -rf /)',
        "lower='ignored'",
      ].join('\n'),
    );
    expect([...env]).toEqual([
      ['APP_VERSION', '1.1.0'],
      ['TARGET_OS', 'Raspberry Pi OS (trixie)'],
    ]);
  });
});

describe('build info', () => {
  it('names an installed release by version, commit, date and fingerprint', async () => {
    const root = await installRoot({
      'package.json': JSON.stringify({ version: '1.1.0' }),
      'release.env': `GIT_SHA='abc1234'\nBUILD_DATE='2026-12-11T20:00:00Z'\nBUILD_SHA256='${SHA256}'\n`,
    });
    expect(readBuildInfo(root)).toEqual({
      version: '1.1.0',
      gitSha: 'abc1234',
      builtAt: '2026-12-11T20:00:00Z',
      sha256: SHA256,
    });
  });

  it('leaves out a placeholder or a malformed fingerprint', async () => {
    const root = await installRoot({
      'package.json': JSON.stringify({ version: '1.1.0' }),
      'release.env': "GIT_SHA='unknown'\nBUILD_SHA256='not-a-hash'\n",
    });
    expect(readBuildInfo(root)).toEqual({
      version: '1.1.0',
      gitSha: null,
      builtAt: null,
      sha256: null,
    });
  });

  it('reads the commit of a development checkout from .git, with no release.env', async () => {
    const root = await installRoot({
      'package.json': JSON.stringify({ version: '1.1.0' }),
      '.git/HEAD': 'ref: refs/heads/feat/x\n',
      '.git/refs/heads/feat/x': `${COMMIT}\n`,
    });
    expect(readBuildInfo(root)).toMatchObject({ gitSha: COMMIT, sha256: null });
  });

  it('finds a packed ref, a detached head, and the repository a few levels up', async () => {
    const packed = await installRoot({
      '.git/HEAD': 'ref: refs/heads/main\n',
      '.git/packed-refs': `# pack-refs with: peeled\n${COMMIT} refs/heads/main\n`,
      'box/software/package.json': '{}',
    });
    expect(readCheckoutCommit(join(packed, 'box', 'software'))).toBe(COMMIT);
    await rm(packed, { recursive: true, force: true });

    const detached = await installRoot({ '.git/HEAD': `${COMMIT}\n` });
    expect(readCheckoutCommit(detached)).toBe(COMMIT);
  });

  it('says nothing for a ref it cannot resolve, rather than guessing', async () => {
    const root = await installRoot({ '.git/HEAD': 'ref: refs/heads/../../escape\n' });
    expect(readCheckoutCommit(root)).toBeNull();
  });

  it('does not look in .git when a release.env exists', async () => {
    const root = await installRoot({
      'release.env': "GIT_SHA='unknown'\n",
      '.git/HEAD': `${COMMIT}\n`,
    });
    expect(readBuildInfo(root).gitSha).toBeNull();
  });

  it('still answers with no package.json at all', async () => {
    expect(readBuildInfo(await installRoot({})).version).toBe('unknown');
  });

  it('finds this checkout from its own location', () => {
    expect(readBuildInfo(INSTALL_ROOT).version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('is served to the panel at GET /api/build', async () => {
    api = await startApi();
    const response = await fetch(api.url('/api/build'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: '9.9.9', gitSha: 'abc1234' });
  });
});

describe('the footer and Device health', () => {
  it('names only the version in the footer', () => {
    expect(
      describeVersion({ version: '1.1.0', gitSha: 'abc1234', builtAt: null, sha256: SHA256 }),
    ).toBe('bloopbox 1.1.0');
  });

  it('lists version, commit, date and SHA-256 in Device health', () => {
    expect(
      describeBuildDetails({
        version: '1.1.0',
        gitSha: 'abc1234def',
        builtAt: '2026-12-11T20:00:00Z',
        sha256: SHA256,
      }),
    ).toEqual([
      ['Version', '1.1.0'],
      ['Commit', 'abc1234'],
      ['Built', '2026-12-11'],
      ['SHA-256', SHA256],
    ]);
  });

  it('shows a development checkout its commit, and says why it has no SHA-256', () => {
    expect(
      describeBuildDetails({ version: '1.1.0', gitSha: COMMIT, builtAt: null, sha256: null }),
    ).toEqual([
      ['Version', '1.1.0'],
      ['Commit', 'abc1234'],
      ['SHA-256', 'none, development build'],
    ]);
    expect(
      describeBuildDetails({ version: '1.1.0', gitSha: null, builtAt: null, sha256: null })[1],
    ).toEqual(['Commit', 'unknown']);
  });
});
