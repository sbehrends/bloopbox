import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Which release this box is running, for the admin panel's footer.
 *
 * `version` comes from `package.json`, which ships in every release beside `dist/`. The rest
 * comes from `release.env`, written by `packaging/Dockerfile.release` and copied next to `dist/`
 * by `install.sh`. A development checkout has none, so its commit is read from `.git` instead and
 * the rest is null.
 *
 * `sha256` fingerprints the application itself — every file under `dist/` plus
 * `package-lock.json`, hashed in name order at build time — so two boxes showing the same one run
 * the same code. It is not the tarball's checksum: a tarball cannot carry its own hash.
 */
export type BuildInfo = {
  readonly version: string;
  readonly gitSha: string | null;
  readonly builtAt: string | null;
  readonly sha256: string | null;
};

/** `KEY='value'`, as the Dockerfile writes it. Parsed, never sourced: this is not a shell. */
const LINE = /^([A-Z][A-Z0-9_]*)='([^']*)'$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SHA1 = /^[0-9a-f]{40}$/;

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

/**
 * The commit `gitDir` has checked out, or null; undefined when there is no repository there.
 *
 * Read from the files rather than by running git: the daemon spawns nothing it does not need,
 * and this only ever matters on a developer's machine. A linked worktree (`.git` is a file)
 * reads as no repository, which costs only the commit line.
 */
function checkedOutCommit(gitDir: string): string | null | undefined {
  const head = readOptional(resolve(gitDir, 'HEAD'))?.trim();
  if (head === undefined) return undefined;
  if (SHA1.test(head)) return head;
  const ref = /^ref: (refs\/[\w./-]+)$/.exec(head)?.[1];
  if (ref === undefined || ref.includes('..')) return null;
  const loose = readOptional(resolve(gitDir, ref))?.trim();
  if (loose !== undefined && SHA1.test(loose)) return loose;
  for (const line of (readOptional(resolve(gitDir, 'packed-refs')) ?? '').split('\n')) {
    const [sha, name] = line.trim().split(' ');
    if (name === ref && sha !== undefined && SHA1.test(sha)) return sha;
  }
  return null;
}

/** Looks a few directories up from `start`, where a checkout keeps `.git`. */
export function readCheckoutCommit(start: string): string | null {
  let dir = start;
  for (let depth = 0; depth < 4; depth += 1) {
    const sha = checkedOutCommit(resolve(dir, '.git'));
    if (sha !== undefined) return sha;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Reads once, at boot: none of it can change without a reinstall, which restarts the daemon. */
export function readBuildInfo(root: string): BuildInfo {
  const releaseEnv = readOptional(resolve(root, 'release.env'));
  const env = parseReleaseEnv(releaseEnv ?? '');
  const sha256 = known(env.get('BUILD_SHA256'));
  return {
    version: readVersion(root),
    gitSha: releaseEnv === null ? readCheckoutCommit(root) : known(env.get('GIT_SHA')),
    builtAt: known(env.get('BUILD_DATE')),
    sha256: sha256 !== null && SHA256.test(sha256) ? sha256 : null,
  };
}

/** The install root: `dist/system/` → two levels up, where `package.json` and `release.env` sit. */
export const INSTALL_ROOT = resolve(import.meta.dirname, '../..');
