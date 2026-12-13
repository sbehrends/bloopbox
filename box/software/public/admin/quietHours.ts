import { card, checkbox, checkboxField, element, field } from '../shared/dom.ts';

/**
 * The Quiet hours card (PRODUCT.md §7): up to three windows — the night and a nap or two — read
 * in one zone. Three rows always show, so the limit is visible rather than discovered: a filled
 * row reads as a sentence with Edit and Remove, an empty one offers Add.
 *
 * Edits stay in the page until Save, which sends every slot at once: the server replaces the
 * list whole, so a removed row is gone rather than merged back in by position.
 */

export type QuietSlotView = { enabled: boolean; startTime: string; endTime: string };
export type QuietHoursView = { timezone: string; slots: QuietSlotView[] };

/** Mirrors `MAX_QUIET_SLOTS` in the schema, which rejects a fourth. */
const SLOT_COUNT = 3;

/** The first window a parent adds is the night; any after it is most likely a nap. */
const FIRST_SLOT: QuietSlotView = { enabled: true, startTime: '20:00', endTime: '07:00' };
const LATER_SLOT: QuietSlotView = { enabled: true, startTime: '13:00', endTime: '15:00' };

type SlotState = { slot: QuietSlotView; editing: boolean };

/** "20:00 → 07:00, overnight": the crossing is said out loud because it is the usual case. */
export function describeSlot(slot: QuietSlotView): string {
  if (slot.startTime === slot.endTime) return `${slot.startTime}: start and end are the same`;
  const overnight = slot.startTime > slot.endTime ? ', overnight' : '';
  return `${slot.startTime} → ${slot.endTime}${overnight}`;
}

/**
 * The zone list, from the browser rather than a list we ship.
 *
 * `Intl.supportedValuesOf` is the whole tzdata and stays current with the browser. Where it
 * is missing the fallback is deliberately tiny — the stored value plus UTC plus wherever this
 * browser thinks it is, which between them cover "leave it alone" and "set it to here", the
 * only two things a parent on an old phone actually needs.
 */
function timeZoneNames(current: string): readonly string[] {
  // try/catch rather than a feature test: TypeScript's lib types `supportedValuesOf` as
  // always present, so an optional call is a lint error even though old browsers lack it.
  let supported: readonly string[] = [];
  try {
    supported = Intl.supportedValuesOf('timeZone');
  } catch {
    supported = [];
  }
  const names = supported.length > 0 ? supported : [browserTimeZone(), 'UTC'];
  return [...new Set([current, ...names])].toSorted((a, b) => a.localeCompare(b));
}

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function timeZoneSelect(current: string): HTMLSelectElement {
  const select = element('select');
  for (const name of timeZoneNames(current)) {
    const option = element('option', undefined, name);
    option.value = name;
    select.append(option);
  }
  select.value = current;
  return select;
}

function slotHead(index: number, ...actions: HTMLButtonElement[]): HTMLElement {
  const row = element('div', 'quiet-slot-head');
  const links = element('div', 'button-row');
  links.append(...actions);
  row.append(element('h3', undefined, `Quiet time ${index + 1}`), links);
  return row;
}

/** A blank time field reads "", and equal times would never be quiet: neither may be saved. */
function isUnusable(slot: QuietSlotView): boolean {
  return slot.startTime === '' || slot.endTime === '' || slot.startTime === slot.endTime;
}

export function renderQuietHours(
  config: QuietHoursView,
  onSave: (patch: unknown) => Promise<void>,
  saveButton: (label: string, run: () => Promise<void>) => HTMLButtonElement,
): HTMLElement {
  const section = card('Quiet hours');
  const slots: SlotState[] = config.slots.map((slot) => ({ slot: { ...slot }, editing: false }));
  const list = element('div', 'quiet-slots');
  const timezone = timeZoneSelect(config.timezone);
  const save = saveButton('Save quiet hours', () =>
    onSave({
      quietHours: { timezone: timezone.value, slots: slots.map((state) => state.slot) },
    }),
  );

  const render = (): void => {
    list.replaceChildren();
    for (let index = 0; index < SLOT_COUNT; index += 1) {
      const state = slots.at(index);
      list.append(
        state === undefined
          ? emptyRow(index)
          : state.editing
            ? editRow(index, state)
            : summaryRow(index, state),
      );
    }
    // An empty window would save and silently never apply, so it is caught here instead.
    save.disabled = slots.some(({ slot }) => isUnusable(slot));
  };

  const link = (label: string, run: () => void): HTMLButtonElement => {
    const button = element('button', 'link-button', label);
    button.type = 'button';
    button.addEventListener('click', () => {
      run();
      render();
    });
    return button;
  };

  const remove = (index: number): HTMLButtonElement =>
    link('Remove', () => {
      slots.splice(index, 1);
    });

  const onOff = (state: SlotState): HTMLLabelElement => {
    const toggle = checkbox(state.slot.enabled);
    toggle.addEventListener('change', () => {
      state.slot.enabled = toggle.checked;
    });
    return checkboxField('On', toggle);
  };

  const emptyRow = (index: number): HTMLElement => {
    const row = element('div', 'quiet-slot is-empty');
    const add = element('button', undefined, 'Add quiet time');
    add.type = 'button';
    add.addEventListener('click', () => {
      slots.push({ slot: { ...(slots.length === 0 ? FIRST_SLOT : LATER_SLOT) }, editing: true });
      render();
    });
    row.append(slotHead(index), add);
    return row;
  };

  const summaryRow = (index: number, state: SlotState): HTMLElement => {
    const row = element('div', 'quiet-slot');
    const summary = element('p', 'quiet-slot-summary', describeSlot(state.slot));
    const edit = link('Edit', () => {
      state.editing = true;
    });
    row.append(slotHead(index, edit, remove(index)), summary, onOff(state));
    return row;
  };

  const editRow = (index: number, state: SlotState): HTMLElement => {
    const row = element('div', 'quiet-slot is-editing');
    const note = element('p', 'field-hint is-bad');
    const time = (value: string, apply: (next: string) => void): HTMLInputElement => {
      const input = element('input');
      input.type = 'time';
      input.value = value;
      input.addEventListener('change', () => {
        apply(input.value);
        refresh();
      });
      return input;
    };
    const start = time(state.slot.startTime, (next) => {
      state.slot.startTime = next;
    });
    const end = time(state.slot.endTime, (next) => {
      state.slot.endTime = next;
    });
    const done = element('button', undefined, 'Done');
    done.type = 'button';
    done.addEventListener('click', () => {
      state.editing = false;
      render();
    });
    const refresh = (): void => {
      // A cleared time field reads "", which the schema would reject on save.
      const blank = start.value === '' || end.value === '';
      const same = !blank && start.value === end.value;
      note.textContent = blank
        ? 'Pick both a start and an end.'
        : same
          ? 'Start and end are the same, so this would never be quiet.'
          : '';
      done.disabled = blank || same;
      save.disabled = slots.some(({ slot }) => isUnusable(slot));
    };
    row.append(
      slotHead(index, remove(index)),
      field('Start', start),
      field('End', end, 'May cross midnight, e.g. 20:00 to 07:00.'),
      note,
      onOff(state),
      done,
    );
    refresh();
    return row;
  };

  render();
  section.append(
    element(
      'p',
      'field-hint',
      'During a quiet time that is on, the box makes none of its own sounds. Voice notes still ' +
        'play when tapped. Use one for the night and the others for naps.',
    ),
    list,
    field(
      'Timezone',
      timezone,
      `Every quiet time is read in this zone, not the box's clock. This browser is in ${browserTimeZone()}.`,
    ),
    save,
  );
  return section;
}
