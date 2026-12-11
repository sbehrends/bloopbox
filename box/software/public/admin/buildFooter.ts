/**
 * The footer naming the release this box runs (`GET /api/build`, `src/system/buildInfo.ts`).
 *
 * What a parent reads out when asking for help, and how to tell two boxes apart after an update:
 * the md5 changes with every build, the version only with a release.
 */

type BuildView = {
  version: string;
  gitSha: string | null;
  builtAt: string | null;
  md5: string | null;
};

function isBuildView(value: unknown): value is BuildView {
  if (typeof value !== 'object' || value === null) return false;
  const record: Record<string, unknown> = { ...value };
  const nullableString = (key: string): boolean =>
    record[key] === null || typeof record[key] === 'string';
  return (
    typeof record['version'] === 'string' &&
    nullableString('gitSha') &&
    nullableString('builtAt') &&
    nullableString('md5')
  );
}

/** The footer's parts, in reading order. DOM-free, so the wording is tested in node. */
export function describeBuild(build: BuildView): string[] {
  const parts = [`bloopbox ${build.version}`];
  if (build.md5 === null) {
    parts.push('development build');
    return parts;
  }
  if (build.gitSha !== null) parts.push(`commit ${build.gitSha.slice(0, 7)}`);
  if (build.builtAt !== null) parts.push(`built ${build.builtAt.slice(0, 10)}`);
  parts.push(`md5 ${build.md5}`);
  return parts;
}

/** Fills the footer; says nothing at all if the box cannot tell, rather than a wrong version. */
// Structural, not HTMLElement: the tests import this module under a tsconfig without the DOM.
export async function renderBuildFooter(footer: { textContent: string | null }): Promise<void> {
  try {
    const response = await fetch('/api/build');
    if (!response.ok) return;
    const payload: unknown = await response.json();
    if (!isBuildView(payload)) return;
    footer.textContent = describeBuild(payload).join(' · ');
  } catch {
    // An older daemon has no such route; the footer stays empty.
  }
}
