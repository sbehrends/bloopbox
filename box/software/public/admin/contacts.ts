import { card, checkbox, checkboxField, element, field, textInput } from '../shared/dom.ts';
import { CHANNEL_TOKENS } from '../shared/theme.ts';
// The same parser the device validates against, rather than a second one that can disagree.
import { parseTarget } from '../../src/config/schema.ts';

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

export function renderContacts(
  contacts: Readonly<Record<ButtonKey, ContactView>>,
  groups: readonly GroupOption[],
  onSave: (patch: unknown) => Promise<void>,
  saveButton: (label: string, run: () => Promise<void>) => HTMLButtonElement,
): HTMLElement {
  const section = card('Contacts');
  const inputs = new Map<
    ButtonKey,
    { name: HTMLInputElement; target: HTMLInputElement; enabled: HTMLInputElement }
  >();

  section.append(
    element(
      'p',
      'field-hint',
      'A button can point at one person or at one group. Only these targets can reach the ' +
        'device — anything else is dropped.',
    ),
  );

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

    /*
     * The resolved JID, shown as it is typed.
     *
     * A phone number is unverifiable by eye — every wrong one looks exactly like a right one,
     * and the device has no screen to report the mistake on later. Echoing what the number
     * will actually become is the only feedback available before a child presses the button
     * and nothing happens.
     */
    const resolved = element('p', 'target-resolved');
    const showResolution = (): void => {
      const raw = target.value.trim();
      if (raw.length === 0) {
        resolved.textContent = '';
        resolved.classList.remove('is-bad');
        return;
      }
      const parsed = parseTarget(raw);
      resolved.classList.toggle('is-bad', parsed === null);
      resolved.textContent =
        parsed === null
          ? 'Not a usable target — a phone number needs its country code.'
          : `${parsed.kind === 'group' ? 'Group' : 'Sends to'} ${parsed.jid}`;
    };
    target.addEventListener('input', showResolution);
    showResolution();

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
    if (groups.length > 0) {
      const picker = element('select');
      const blank = element('option');
      blank.value = '';
      blank.textContent = '— pick a group —';
      picker.append(blank);
      for (const group of groups) {
        const option = element('option');
        option.value = group.id;
        option.textContent = group.subject;
        if (group.id === contact.target) option.selected = true;
        picker.append(option);
      }
      picker.addEventListener('change', () => {
        if (picker.value.length === 0) return;
        target.value = picker.value;
        showResolution();
        // Adopt the group's name unless the parent has already written one.
        const chosen = groups.find((group) => group.id === picker.value);
        if (chosen && name.value.trim().length === 0) name.value = chosen.subject.slice(0, 24);
      });
      row.append(field('Or choose a group', picker));
    }

    row.append(checkboxField('Enabled', enabled));
    inputs.set(key, { name, target, enabled });
    section.append(row);
  }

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
      const patch: Partial<Record<ButtonKey, ContactView>> = {};
      for (const key of BUTTON_KEYS) {
        const row = inputs.get(key);
        if (!row) continue;
        patch[key] = {
          name: row.name.value.trim(),
          target: row.target.value.trim(),
          enabled: row.enabled.checked,
        };
      }
      return onSave({ contacts: patch });
    }),
  );

  return section;
}
