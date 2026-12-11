/**
 * Finding a group by name in the Contacts card. DOM-free, so it is tested in node.
 *
 * An account can be in dozens of groups, most of them noise to this box, so the card lists only
 * what the parent's search matches — and always the group the button already has, so the current
 * choice never vanishes from view while they type.
 */

export type GroupOption = { id: string; subject: string };

/** How many matches the card lists at once; past this, the parent types more. */
export const GROUP_LIST_LIMIT = 6;

export type GroupMatches = {
  readonly shown: readonly GroupOption[];
  /** Matches left out by the limit. */
  readonly hidden: number;
};

/** Case and accents ignored: "Familia" finds "Família", "abuela" finds "Abuela 💛". */
export function foldForSearch(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

export function matchGroups(
  groups: readonly GroupOption[],
  query: string,
  selectedId: string | null,
  limit: number = GROUP_LIST_LIMIT,
): GroupMatches {
  const needle = foldForSearch(query);
  const selected = groups.find((group) => group.id === selectedId);
  const matches = groups
    .filter((group) => group.id !== selectedId)
    .filter((group) => needle.length === 0 || foldForSearch(group.subject).includes(needle))
    .toSorted((a, b) => a.subject.localeCompare(b.subject));
  const room = Math.max(0, limit - (selected ? 1 : 0));
  return {
    shown: [...(selected ? [selected] : []), ...matches.slice(0, room)],
    hidden: Math.max(0, matches.length - room),
  };
}
