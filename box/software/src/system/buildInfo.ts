import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Which release this box is running, for the admin panel's footer.
 *
 * `version` comes from `package.json`, which ships in every release beside `dist/`. The rest
 * comes from `release.env`, written by `packaging/Dockerfile.release` and copied next to `dist/`
 * by `install.sh`; a development checkout has none, so those fields are null there.
 *
 * `md5` fingerprints the application itself — every file under `dist/` plus `package-lock.json`,
 * hashed in name order at build time — so two boxes showing the same one run the same code. It is
 * not the tarball's checksum: a tarball cannot carry its own hash.
 */
export type BuildInfo = {
  readonly version: string;
  readonly gitSha: string | null;
  readonly builtAt: string | null;
  readonly md5: string | null;
};

/** `KEY='value'`, as the Dockerfile writes it. Parsed, never sourced: this is not a shell. */
const LINE = /^([A-Z][A-Z0-9_]*)='([^']*)'$/;
const MD5 = /^[0-9a-f]{32}$/;

export function parseReleaseEnv(text: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const match = LINE.exec(raw.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) values.set(match[1], match[2]);
  }
  return values;
}

/** A value the Dockerfile writes as a placeholder when it was not told one. */
function known(value: string | undefined): string | null {
  return value === undefined || value.length === 0 || value === 'unknown' ? null : value;
}

function readOptional(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function readVersion(root: string): string {
  const text = readOptional(resolve(root, 'package.json'));
  if (text === null) return 'unknown';
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
      return typeof parsed.version === 'string' ? parsed.version : 'unknown';
    }
  } catch {
    // A malformed package.json would not have booted the daemon; fall through regardless.
  }
  return 'unknown';
}

/** Reads once, at boot: none of it can change without a reinstall, which restarts the daemon. */
export function readBuildInfo(root: string): BuildInfo {
  const env = parseReleaseEnv(readOptional(resolve(root, 'release.env')) ?? '');
  const md5 = known(env.get('BUILD_MD5'));
  return {
    version: readVersion(root),
    gitSha: known(env.get('GIT_SHA')),
    builtAt: known(env.get('BUILD_DATE')),
    md5: md5 !== null && MD5.test(md5) ? md5 : null,
  };
}

/** The install root: `dist/system/` → two levels up, where `package.json` and `release.env` sit. */
export const INSTALL_ROOT = resolve(import.meta.dirname, '../..');
