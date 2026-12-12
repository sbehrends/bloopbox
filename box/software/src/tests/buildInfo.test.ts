import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSTALL_ROOT, parseReleaseEnv, readBuildInfo } from '../system/buildInfo.ts';
import { describeBuildDetails, describeVersion } from '../../public/admin/buildFooter.ts';
import { startApi, type Harness } from './support/apiHarness.ts';

/** The release the admin panel's footer names: package.json plus the Dockerfile's release.env. */

const MD5 = '0123456789abcdef0123456789abcdef';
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
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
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
      'release.env': `GIT_SHA='abc1234'\nBUILD_DATE='2026-12-11T20:00:00Z'\nBUILD_MD5='${MD5}'\n`,
    });
    expect(readBuildInfo(root)).toEqual({
      version: '1.1.0',
      gitSha: 'abc1234',
      builtAt: '2026-12-11T20:00:00Z',
      md5: MD5,
    });
  });

  it('leaves out what a development checkout does not have, or a placeholder', async () => {
    const root = await installRoot({
      'package.json': JSON.stringify({ version: '1.1.0' }),
      'release.env': "GIT_SHA='unknown'\nBUILD_MD5='not-a-hash'\n",
    });
    expect(readBuildInfo(root)).toEqual({
      version: '1.1.0',
      gitSha: null,
      builtAt: null,
      md5: null,
    });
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
    expect(describeVersion({ version: '1.1.0', gitSha: 'abc1234', builtAt: null, md5: MD5 })).toBe(
      'bloopbox 1.1.0',
    );
  });

  it('lists commit, date and md5 in Device health', () => {
    expect(
      describeBuildDetails({
        version: '1.1.0',
        gitSha: 'abc1234def',
        builtAt: '2026-12-11T20:00:00Z',
        md5: MD5,
      }),
    ).toEqual([
      ['Commit', 'abc1234'],
      ['Built', '2026-12-11'],
      ['Build md5', MD5],
    ]);
  });

  it('calls a checkout without a release fingerprint a development build', () => {
    expect(
      describeBuildDetails({ version: '1.1.0', gitSha: null, builtAt: null, md5: null }),
    ).toEqual([['Build', 'development build']]);
  });
});
