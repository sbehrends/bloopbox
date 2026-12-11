import { card, checkbox, checkboxField, element, field, textInput } from '../shared/dom.ts';
import { CHANNEL_TOKENS } from '../shared/theme.ts';
// The same rules the device validates against, rather than a second copy that can disagree.
import { duplicateTargets, parseTarget } from '../../src/config/schema.ts';

/**
 * The Contacts card: which person or group each of the three buttons reaches (PRODUCT.md §3).
 *
 * Its own module so the panel's entry stays under its line cap. It knows nothing about the API:
 * the caller hands it the config, the group list and the save path.
 */

export type ButtonKey = 'button1' | 'button2' | 'button3';

export type ContactView = { name: string; target: string; enabled: boolean };

export type GroupOption = { id: string; subject: string };

export const BUTTON_KEYS: readonly ButtonKey[] = ['button1', 'button2', 'button3'];
export const BUTTON_LABELS: Record<ButtonKey, string> = {
  button1: 'Button 1 (left)',
  button2: 'Button 2 (centre)',
  button3: 'Button 3 (right)',
};

type ContactRow = {
  readonly name: HTMLInputElement;
  readonly target: HTMLInputElement;
  readonly enabled: HTMLInputElement;
  readonly resolved: HTMLElement;
  readonly picker: HTMLSelectElement | null;
};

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

  const current = (): Record<ButtonKey, ContactView> => {
    const view = (key: ButtonKey): ContactView => {
      const row = rows.get(key);
      return {
        name: row?.name.value.trim() ?? '',
        target: row?.target.value.trim() ?? '',
        enabled: row?.enabled.checked ?? false,
      };
    };
    return { button1: view('button1'), button2: view('button2'), button3: view('button3') };
  };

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
      const raw = values[key].target;
      const parsed = raw.length === 0 ? null : parseTarget(raw);
      const firstHolder = duplicates.get(key);
      let message = '';
      let bad = false;
      if (raw.length > 0 && parsed === null) {
        message = 'Not a usable target — a phone number needs its country code.';
        bad = true;
      } else if (firstHolder !== undefined) {
        message = `Already on ${BUTTON_LABELS[firstHolder]}. One button, one contact or group.`;
        bad = true;
      } else if (parsed) {
        /*
         * The resolved JID, shown as it is typed. A phone number is unverifiable by eye — every
         * wrong one looks exactly like a right one, and the device has no screen to report the
         * mistake on later.
         */
        message = `${parsed.kind === 'group' ? 'Group' : 'Sends to'} ${parsed.jid}`;
      }
      row.resolved.textContent = message;
      row.resolved.classList.toggle('is-bad', bad);
      if (bad) valid = false;

      // A group already on another button cannot be picked again.
      if (row.picker) {
        for (const option of row.picker.options) {
          if (option.value.length === 0) continue;
          const holder = BUTTON_KEYS.find(
            (other) =>
              other !== key && values[other].enabled && values[other].target === option.value,
          );
          option.disabled = holder !== undefined;
          const subject =
            groups.find((group) => group.id === option.value)?.subject ?? option.value;
          option.textContent = holder
            ? `${subject} — already on ${BUTTON_LABELS[holder]}`
            : subject;
        }
      }
    }
    return valid;
  };

  for (const [index, key] of BUTTON_KEYS.entries()) {
    const contact = contacts[key];
    const row = element('div', 'contact');
    // The buttons are colour-coded on the enclosure (PRODUCT.md §1); the row wears the same colour
    // so a parent matches the form to the thing in front of the child without reading it.
    row.style.setProperty('--channel', `var(${CHANNEL_TOKENS[index] ?? '--border-strong'})`);
    row.append(element('h3', undefined, BUTTON_LABELS[key]));

    const name = textInput(contact.name, { maxLength: 24 });
    const target = textInput(contact.target, { placeholder: '15551234567' });
    const enabled = checkbox(contact.enabled);
    const resolved = element('p', 'target-resolved');
    target.addEventListener('input', refresh);
    enabled.addEventListener('change', refresh);

    row.append(
      field('Name', name),
      field(
        'Phone number or group',
        target,
        'Phone: country code first. A +, 00, spaces or dashes are fine. ' +
          'Groups end in @g.us — use the picker.',
      ),
      resolved,
    );

    // A group JID is opaque, so offer the ones this account is actually in.
    let picker: HTMLSelectElement | null = null;
    if (groups.length > 0) {
      const select = element('select');
      const blank = element('option');
      blank.value = '';
      blank.textContent = '— pick a group —';
      select.append(blank);
      for (const group of groups) {
        const option = element('option');
        option.value = group.id;
        option.textContent = group.subject;
        if (group.id === contact.target) option.selected = true;
        select.append(option);
      }
      select.addEventListener('change', () => {
        if (select.value.length === 0) return;
        target.value = select.value;
        // Adopt the group's name unless the parent has already written one.
        const chosen = groups.find((group) => group.id === select.value);
        if (chosen && name.value.trim().length === 0) name.value = chosen.subject.slice(0, 24);
        refresh();
      });
      row.append(field('Or choose a group', select));
      picker = select;
    }

    row.append(checkboxField('Enabled', enabled));
    rows.set(key, { name, target, enabled, resolved, picker });
    section.append(row);
  }
  refresh();

  if (groups.length === 0) {
    section.append(
      element(
        'p',
        'field-hint',
        'No group list available — link WhatsApp first, then reload to pick from your groups.',
      ),
    );
  }

  section.append(
    saveButton('Save contacts', () => {
      // The device refuses the same things; checking here says which row, before a round trip.
      if (!refresh()) return Promise.reject(new Error('Fix the contacts marked in red first.'));
      return onSave({ contacts: current() });
    }),
  );

  return section;
}
