import { card, element, field, textInput } from '../shared/dom.ts';
import { CHANNEL_TOKENS } from '../shared/theme.ts';
// The same rules the device validates against, rather than a second copy that can disagree.
import { duplicateTargets, parseTarget } from '../../src/config/schema.ts';
import { matchGroups, type GroupOption } from './groupSearch.ts';

/**
 * The Contacts card: which person or group each of the three buttons reaches (PRODUCT.md §3).
 *
 * Its own module so the panel's entry stays under its line cap. It knows nothing about the API:
 * the caller hands it the config, the group list and the save path.
 *
 * A button works exactly when it has a contact. There is no separate on/off switch: `enabled` is
 * still stored, so an older release can read the file, but the panel derives it from the target
 * and Clear is how a button is turned off.
 */

export type ButtonKey = 'button1' | 'button2' | 'button3';

export type ContactView = { name: string; target: string; enabled: boolean };

export type { GroupOption } from './groupSearch.ts';

/** What a button reaches. A parent picks this first, so each kind gets only its own control. */
type TargetKind = 'phone' | 'group';

export const BUTTON_KEYS: readonly ButtonKey[] = ['button1', 'button2', 'button3'];
export const BUTTON_LABELS: Record<ButtonKey, string> = {
  button1: 'Button 1 (left)',
  button2: 'Button 2 (centre)',
  button3: 'Button 3 (right)',
};

/**
 * The site's portrait page: frames a photo of each contact to print for the box. It runs in the
 * browser and nothing is uploaded, so linking out from the device's own panel sends no data.
 */
export const PORTRAIT_PRINT_URL = 'https://bloopbox.vercel.app/portrait-print/';

/** Stored on an empty button, where the schema still wants a name. Matches config.default.json. */
const EMPTY_NAMES: Record<ButtonKey, string> = {
  button1: 'Button 1',
  button2: 'Button 2',
  button3: 'Button 3',
};

type ContactRow = {
  readonly name: HTMLInputElement;
  /** The phone number in phone mode, the chosen group's id in group mode, or empty. */
  readonly target: () => string;
  /** The JID the target resolves to, or nothing. */
  readonly resolved: HTMLElement;
  /** What is wrong with the row, or what an empty one means. */
  readonly note: HTMLElement;
  readonly clear: HTMLButtonElement;
  /** Redraws the group list against the other rows, which may have taken a group since. */
  readonly sync: (values: Readonly<Record<ButtonKey, ContactView>>) => void;
  /** Switched off by a release that still had the switch; see `noteFor`. */
  readonly wasOff: boolean;
};

type RowState = { readonly message: string; readonly bad: boolean };

/** Read from the inputs, not the config: the same shape the save sends and the checks judge. */
function readRow(key: ButtonKey, row: ContactRow | undefined): ContactView {
  const name = row?.name.value.trim() ?? '';
  const target = row?.target().trim() ?? '';
  return {
    name: target.length === 0 && name.length === 0 ? EMPTY_NAMES[key] : name,
    target,
    enabled: target.length > 0,
  };
}

function noteFor(
  view: ContactView,
  rawName: string,
  wasOff: boolean,
  firstHolder: ButtonKey | undefined,
): RowState {
  if (view.target.length === 0) {
    return { message: 'No contact — this button does nothing until you add one.', bad: false };
  }
  if (parseTarget(view.target) === null) {
    // A group comes from the list and always parses, so this can only be a phone number.
    return { message: 'Not a usable target — a phone number needs its country code.', bad: true };
  }
  if (firstHolder !== undefined) {
    return {
      message: `Already on ${BUTTON_LABELS[firstHolder]}. One button, one contact or group.`,
      bad: true,
    };
  }
  if (rawName.length === 0) return { message: 'Give this contact a name.', bad: true };
  /*
   * A contact an older release had switched off. There is no "off" any more, so saving turns it
   * back on: said here, beside the row, so it is never a surprise.
   */
  if (wasOff) {
    return {
      message: 'This button was switched off. Saving switches it on — use Clear to leave it empty.',
      bad: false,
    };
  }
  return { message: '', bad: false };
}

export function renderContacts(
  contacts: Readonly<Record<ButtonKey, ContactView>>,
  groups: readonly GroupOption[],
  onSave: (patch: unknown) => Promise<void>,
  saveButton: (label: string, run: () => Promise<void>) => HTMLButtonElement,
): HTMLElement {
  const section = card('Contacts');
  const rows = new Map<ButtonKey, ContactRow>();

  section.append(
    element(
      'p',
      'field-hint',
      'Each button points at one person or one group, and no two buttons at the same one. Only ' +
        'these can reach the device — anything else is dropped.',
    ),
  );

  const current = (): Record<ButtonKey, ContactView> => ({
    button1: readRow('button1', rows.get('button1')),
    button2: readRow('button2', rows.get('button2')),
    button3: readRow('button3', rows.get('button3')),
  });

  /**
   * Re-judges every row against the others.
   *
   * A duplicate is a property of the set, not of one row, so a change to one row can make or clear
   * the problem on another. Returns whether the form is fit to save.
   */
  const refresh = (): boolean => {
    const values = current();
    const duplicates = duplicateTargets(values);
    let valid = true;
    for (const [key, row] of rows) {
      const view = values[key];
      const parsed = parseTarget(view.target);
      /*
       * The resolved JID, shown as it is typed. A phone number is unverifiable by eye — every
       * wrong one looks exactly like a right one, and the device has no screen to report the
       * mistake on later.
       */
      row.resolved.textContent = parsed
        ? `${parsed.kind === 'group' ? 'Group' : 'Sends to'} ${parsed.jid}`
        : '';
      const state = noteFor(view, row.name.value.trim(), row.wasOff, duplicates.get(key));
      row.note.textContent = state.message;
      row.note.classList.toggle('is-bad', state.bad);
      if (state.bad) valid = false;
      row.clear.disabled = view.target.length === 0 && row.name.value.trim().length === 0;

      row.sync(values);
    }
    return valid;
  };

  for (const [index, key] of BUTTON_KEYS.entries()) {
    const contact = contacts[key];
    const assigned = contact.target.length > 0;
    const row = element('div', 'contact');
    // The buttons are colour-coded on the enclosure (PRODUCT.md §1); the row wears the same colour
    // so a parent matches the form to the thing in front of the child without reading it.
    row.style.setProperty('--channel', `var(${CHANNEL_TOKENS[index] ?? '--border-strong'})`);

    // An empty button's stored name is a placeholder, not something the parent wrote.
    const name = textInput(assigned ? contact.name : '', {
      maxLength: 24,
      placeholder: 'e.g. Grandma',
    });
    const startsAsGroup = parseTarget(contact.target)?.kind === 'group';
    let kind: TargetKind = startsAsGroup ? 'group' : 'phone';
    let groupId: string | null = startsAsGroup ? contact.target : null;
    // A group this account has since left still shows, under its address, until it is replaced.
    const options: GroupOption[] =
      groupId !== null && !groups.some((group) => group.id === groupId)
        ? [...groups, { id: groupId, subject: groupId }]
        : [...groups];

    const phone = textInput(startsAsGroup ? '' : contact.target, {
      placeholder: '15551234567',
      inputMode: 'tel',
      autocomplete: 'off',
    });
    const resolved = element('p', 'target-resolved');
    const note = element('p', 'field-hint contact-note');
    const clear = element('button', 'link-button', 'Clear');
    clear.type = 'button';

    const head = element('div', 'contact-head');
    head.append(element('h3', undefined, BUTTON_LABELS[key]), clear);

    // Phone or group first, so each kind gets only its own control.
    const kindSwitch = element('div', 'kind-switch');
    kindSwitch.setAttribute('role', 'radiogroup');
    kindSwitch.setAttribute('aria-label', `What ${BUTTON_LABELS[key]} reaches`);
    const kindButtons = new Map<TargetKind, HTMLButtonElement>();
    for (const [value, label] of [
      ['phone', 'A phone number'],
      ['group', 'A WhatsApp group'],
    ] as const) {
      const option = element('button', 'choice', label);
      option.type = 'button';
      option.setAttribute('role', 'radio');
      option.addEventListener('click', () => {
        setKind(value);
        (value === 'phone' ? phone : search).focus();
      });
      kindButtons.set(value, option);
      kindSwitch.append(option);
    }

    const phonePanel = field(
      'Phone number',
      phone,
      'Country code first. A +, 00, spaces or dashes are fine.',
    );

    const search = textInput('', {
      placeholder: 'Type part of its name',
      autocomplete: 'off',
      enterKeyHint: 'search',
    });
    const list = element('div', 'group-list');
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', `Groups for ${BUTTON_LABELS[key]}`);
    const more = element('p', 'field-hint');
    const groupPanel = element('div', 'group-panel');
    if (options.length === 0) {
      groupPanel.append(
        element(
          'p',
          'field-hint',
          'No groups to choose from yet — link WhatsApp first, then reload this page.',
        ),
      );
    } else {
      groupPanel.append(field('Find a group', search), list, more);
    }

    // The other rows decide which groups are taken, so the list is redrawn from refresh().
    const sync = (values: Readonly<Record<ButtonKey, ContactView>>): void => {
      // Once a group is chosen the row shows just that one, until the parent searches again.
      const settled = groupId !== null && search.value.trim().length === 0;
      const { shown, hidden } = matchGroups(
        options,
        search.value,
        groupId,
        settled ? 1 : undefined,
      );
      list.replaceChildren();
      for (const group of shown) {
        const holder = BUTTON_KEYS.find(
          (other) => other !== key && values[other].target === group.id,
        );
        const option = element('button', 'choice');
        option.type = 'button';
        option.setAttribute('role', 'radio');
        option.setAttribute('aria-checked', String(group.id === groupId));
        option.disabled = holder !== undefined && group.id !== groupId;
        option.append(element('span', 'choice-name', group.subject));
        if (holder) option.append(element('span', 'choice-meta', `on ${BUTTON_LABELS[holder]}`));
        option.addEventListener('click', () => {
          const previous = options.find((candidate) => candidate.id === groupId)?.subject;
          groupId = group.id;
          search.value = '';
          // Adopt the group's name unless the parent wrote their own.
          const written = name.value.trim();
          if (written.length === 0 || written === previous?.slice(0, 24)) {
            name.value = group.subject.slice(0, 24);
          }
          refresh();
          // The list was just redrawn under the pointer; keep keyboard focus on the choice.
          list.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
        });
        list.append(option);
      }
      if (settled) {
        more.textContent = hidden > 0 ? 'To pick a different group, type part of its name.' : '';
      } else if (shown.length === 0) {
        more.textContent = `No group matches “${search.value.trim()}”.`;
      } else if (hidden > 0) {
        more.textContent = `${hidden} more — type to narrow it down.`;
      } else {
        more.textContent = '';
      }
    };

    const setKind = (next: TargetKind): void => {
      kind = next;
      for (const [value, option] of kindButtons) {
        option.setAttribute('aria-checked', String(value === kind));
      }
      phonePanel.hidden = kind !== 'phone';
      groupPanel.hidden = kind !== 'group';
      refresh();
    };

    row.append(
      head,
      field('Name', name),
      element('span', 'field-label', 'Who does this button reach?'),
      kindSwitch,
      phonePanel,
      groupPanel,
      resolved,
    );
    row.append(note);

    // Empties the row; the save that follows is what switches the button off.
    clear.addEventListener('click', () => {
      name.value = '';
      phone.value = '';
      search.value = '';
      groupId = null;
      refresh();
      (kind === 'phone' ? phone : name).focus();
    });
    name.addEventListener('input', refresh);
    phone.addEventListener('input', refresh);
    search.addEventListener('input', refresh);

    rows.set(key, {
      name,
      target: () => (kind === 'phone' ? phone.value : (groupId ?? '')),
      resolved,
      note,
      clear,
      sync,
      wasOff: assigned && !contact.enabled,
    });
    section.append(row);
    setKind(kind);
  }
  refresh();

  section.append(
    saveButton('Save contacts', () => {
      // The device refuses the same things; checking here says which row, before a round trip.
      if (!refresh()) return Promise.reject(new Error('Fix the contacts marked in red first.'));
      return onSave({ contacts: current() });
    }),
  );

  // A child knows Grandma before they know yellow, so the colours are worth a face each.
  const portraits = element('p', 'field-hint portrait-link');
  const link = element('a', undefined, 'Print a photo of each contact');
  link.href = PORTRAIT_PRINT_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  portraits.append(
    link,
    ' to put beside the buttons. It frames them true to size in your browser; nothing is uploaded.',
  );
  section.append(portraits);

  return section;
}
