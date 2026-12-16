import { describe, expect, it } from 'vitest';
import { foldForSearch, matchGroups } from '../../public/admin/groupSearch.ts';

/** The Contacts card's group search: what a parent types, and which groups it lists. */

const groups = [
  { id: 'a@g.us', subject: 'Família Silva' },
  { id: 'b@g.us', subject: 'Abuela 💛' },
  { id: 'c@g.us', subject: 'Kita parents' },
  { id: 'd@g.us', subject: 'Football 5-a-side' },
  { id: 'e@g.us', subject: 'Family' },
];

const subjects = (query: string, selected: string | null = null, limit?: number): string[] =>
  matchGroups(groups, query, selected, limit).shown.map((group) => group.subject);

describe('finding a group by name', () => {
  it('ignores case and accents', () => {
    expect(foldForSearch('  FAMÍLIA ')).toBe('familia');
    expect(subjects('familia')).toEqual(['Família Silva']);
    expect(subjects('ABUELA')).toEqual(['Abuela 💛']);
  });

  it('lists every group, by name, before anything is typed', () => {
    expect(subjects('')).toEqual([
      'Abuela 💛',
      'Família Silva',
      'Family',
      'Football 5-a-side',
      'Kita parents',
    ]);
  });

  it('keeps the chosen group first, whatever is typed', () => {
    expect(subjects('kita', 'e@g.us')).toEqual(['Family', 'Kita parents']);
  });

  it('caps the list and says how many it left out', () => {
    expect(matchGroups(groups, '', 'c@g.us', 3)).toEqual({
      shown: [groups[2], groups[1], groups[0]],
      hidden: 2,
    });
  });

  it('ignores emoji, wherever they sit in a name', () => {
    const withEmoji = [
      { id: 'f@g.us', subject: 'Família 🏠 Silva' },
      { id: 'g@g.us', subject: '👨‍👩‍👧‍👦Primos🇦🇷' },
      { id: 'h@g.us', subject: 'Abuelos 👵🏽👴🏽' },
    ];
    const find = (query: string): string[] =>
      matchGroups(withEmoji, query, null).shown.map((group) => group.id);
    expect(foldForSearch('👨‍👩‍👧‍👦Primos🇦🇷')).toBe('primos');
    expect(find('familia silva')).toEqual(['f@g.us']);
    expect(find('primos')).toEqual(['g@g.us']);
    expect(find('abuelos')).toEqual(['h@g.us']);
    // A query of only emoji folds to nothing, so it narrows nothing.
    expect(find('🏠')).toHaveLength(3);
  });

  it('matches each typed word, in any order', () => {
    expect(subjects('silva fam')).toEqual(['Família Silva']);
    expect(subjects('fam   silva')).toEqual(['Família Silva']);
    expect(subjects('fam kita')).toEqual([]);
  });

  it('finds nothing rather than everything for a query that matches nothing', () => {
    expect(matchGroups(groups, 'zzz', null)).toEqual({ shown: [], hidden: 0 });
  });
});
