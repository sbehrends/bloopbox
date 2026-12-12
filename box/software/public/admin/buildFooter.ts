/**
 * Which release this box runs (`GET /api/build`, `src/system/buildInfo.ts`).
 *
 * The footer names the version, which is what a parent reads out when asking for help. The
 * commit, date and md5 tell two builds of one version apart, which only matters to whoever is
 * debugging, so they sit in Device health with the other readings.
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

/** The footer line. DOM-free, so the wording is tested in node. */
export function describeVersion(build: BuildView): string {
  return `bloopbox ${build.version}`;
}

/** Device health's build readings, as `[label, value]` pairs in reading order. */
export function describeBuildDetails(build: BuildView): [string, string][] {
  if (build.md5 === null) return [['Build', 'development build']];
  const details: [string, string][] = [];
  if (build.gitSha !== null) details.push(['Commit', build.gitSha.slice(0, 7)]);
  if (build.builtAt !== null) details.push(['Built', build.builtAt.slice(0, 10)]);
  details.push(['Build md5', build.md5]);
  return details;
}

let pending: Promise<BuildView | null> | null = null;

/** Asked once per page: the footer and the health card share the answer. */
export function fetchBuild(): Promise<BuildView | null> {
  pending ??= (async () => {
    try {
      const response = await fetch('/api/build');
      if (!response.ok) return null;
      const payload: unknown = await response.json();
      return isBuildView(payload) ? payload : null;
    } catch {
      // An older daemon has no such route.
      return null;
    }
  })();
  return pending;
}

/** Fills the footer; says nothing at all if the box cannot tell, rather than a wrong version. */
// Structural, not HTMLElement: the tests import this module under a tsconfig without the DOM.
export async function renderBuildFooter(footer: { textContent: string | null }): Promise<void> {
  const build = await fetchBuild();
  if (build !== null) footer.textContent = describeVersion(build);
}
