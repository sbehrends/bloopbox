import * as z from 'zod';

/**
 * The device configuration schema (PRODUCT.md §3) and the single source of truth for
 * its TypeScript types — never hand-write a parallel interface, add the field here.
 *
 * This schema guards both directions:
 *   - reading  /data/config.json at boot (corrupt file -> fall back to defaults)
 *   - writing  from the captive portal / admin API (bad input -> rejected, not persisted)
 *
 * A toddler's only interface to this device is three buttons, so a bad config cannot be
 * diagnosed or corrected by the user. Validation is the safety net.
 */

/** Buttons are fixed at three, positioned left / centre / right. */
export const BUTTON_KEYS = ['button1', 'button2', 'button3'] as const;
export type ButtonKey = (typeof BUTTON_KEYS)[number];

/** Zero-based LED/button index used by the HAL. */
export type ButtonIndex = 0 | 1 | 2;

/** Explicit map rather than `indexOf`, so the types line up without a cast. */
const BUTTON_KEY_TO_INDEX: Readonly<Record<ButtonKey, ButtonIndex>> = {
  button1: 0,
  button2: 1,
  button3: 2,
};

export function buttonKeyToIndex(key: ButtonKey): ButtonIndex {
  return BUTTON_KEY_TO_INDEX[key];
}

export function buttonIndexToKey(index: ButtonIndex): ButtonKey {
  // BUTTON_KEYS is a fixed 3-tuple and ButtonIndex is 0 | 1 | 2, so this is total.
  return BUTTON_KEYS[index];
}

/** "HH:MM" on a 24-hour clock. */
const timeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a 24-hour time like "20:00"');

/**
 * The zone a quiet-hours window is expressed in.
 *
 * `UTC` because it is the only answer that is never a wrong *guess* — every alternative
 * claims to know where the family lives.
 *
 * What it is emphatically **not** is the device clock. Measured on a freshly flashed box
 * 2026-08-17: Raspberry Pi OS defaults to **Europe/London**, and `date` there read BST, an
 * hour off UTC. So the untrustworthy reading is not a neutral one that happens to be wrong —
 * it is a real, plausible-looking zone that is simply somebody else's. A 20:00–07:00 window
 * read against it is silently shifted, which on a screenless device looks like "the box
 * stopped chiming" and nothing else.
 */
export const DEFAULT_TIMEZONE = 'UTC';

/**
 * Whether ICU knows this zone name.
 *
 * Asked of the runtime rather than checked against a shipped list: the list would be a second
 * copy of the tzdata, and it would rot. `Intl.DateTimeFormat` throws `RangeError` for a name
 * it does not recognise, which is exactly the question. Called without `new` on purpose — it
 * is a constructor that also works as a plain function, and the result is thrown away.
 */
export function isKnownTimeZone(name: string): boolean {
  try {
    Intl.DateTimeFormat('en-GB', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** An IANA zone name — "Europe/Berlin", "America/Argentina/Buenos_Aires", "UTC". */
const timeZoneSchema = z
  .string()
  .refine(isKnownTimeZone, 'must be an IANA timezone name like "Europe/Berlin"')
  .default(DEFAULT_TIMEZONE);

/**
 * What a button is wired to. Either one person or one group.
 *
 * A group is as valid a destination as a person — "the family chat" on Button 2 is a natural
 * thing to want — and WhatsApp addresses both with a JID, so the pipeline needs no special
 * case beyond recognising which is which.
 */
export const TARGET_KINDS = ['individual', 'group'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

/** What a JID's user part must look like once every dialling convention is stripped off. */
const BARE_DIGITS = /^\d{7,15}$/;

/** The suffix WhatsApp gives an individual, as opposed to a group. */
const USER_SUFFIX = '@s.whatsapp.net';

/** Separators people paste along with a number: "+54 9 11 5555-5555", "(011) 5555.5555". */
const PHONE_PUNCTUATION = /[\s().\- ‐-―]/g;
/**
 * Group JIDs are `<id>@g.us`, where the id is usually `<creator>-<timestamp>` but is opaque.
 * Nobody types one from memory, so the admin panel offers a picker fed by the bridge.
 */
const GROUP_PATTERN = /^[\w.-]{5,}@g\.us$/;

export type ParsedTarget = { readonly kind: TargetKind; readonly jid: string };

/**
 * Reduces however a parent wrote a phone number to the bare digits of a JID.
 *
 * A JID's user part is E.164 digits and nothing else — no `+`, no separators, and no way to
 * tell a good number from a bad one by looking. That makes a wrong-but-plausible target the
 * worst failure this config has: it validates, it saves, the panel shows the button
 * configured, and the button is silently dead in both directions on a device with no screen.
 * So anything that is unambiguously a dialling convention is removed, and anything genuinely
 * ambiguous is rejected rather than guessed at.
 *
 * Removed, because neither can ever appear in a JID:
 *   - separators — spaces, dashes of every Unicode flavour, dots, parentheses
 *   - one leading `+` or `00`, the two spellings of "dial internationally"
 *
 * Rejected, not guessed:
 *   - a remaining leading `0`, which is a *national* trunk prefix. `01155555555` is missing
 *     its country code, and inventing one would produce a number that reaches a stranger.
 *     Country codes never begin with 0, so a surviving leading zero is always a mistake.
 *
 * Exported because `WhatsAppClient#requestPairingCode` needs the exact same reduction — typing
 * `0049…` instead of `49…` for the pairing phone number produces a bare-digits string that is
 * valid-looking (right length, all digits) but identifies no one, and WhatsApp's only response
 * to that is a generic "couldn't link device" with no hint of why.
 */
export function normalisePhone(value: string): string | null {
  const withoutSuffix = value.endsWith(USER_SUFFIX) ? value.slice(0, -USER_SUFFIX.length) : value;
  const stripped = withoutSuffix.replace(PHONE_PUNCTUATION, '');
  let bare = stripped;
  if (bare.startsWith('+')) bare = bare.slice(1);
  else if (bare.startsWith('00')) bare = bare.slice(2);
  if (!BARE_DIGITS.test(bare)) return null;
  if (bare.startsWith('0')) return null;
  return bare;
}

/** Normalises a configured target into a JID, or null if it is unusable. */
export function parseTarget(raw: string): ParsedTarget | null {
  const value = raw.trim();
  if (value.length === 0) return null;
  if (GROUP_PATTERN.test(value)) return { kind: 'group', jid: value };
  const digits = normalisePhone(value);
  if (digits === null) return null;
  return { kind: 'individual', jid: `${digits}${USER_SUFFIX}` };
}

const targetSchema = z
  .string()
  .max(128)
  .refine((value) => value.length === 0 || parseTarget(value) !== null, {
    error:
      'must be a phone number with its country code (7-15 digits; +, 00, spaces and dashes ' +
      'are fine, a leading 0 without a country code is not) or a group id ending in @g.us',
  });

/**
 * Reads the legacy `phone` field as `target`.
 *
 * `target` replaced `phone` when groups became valid destinations. Devices already have a
 * config.json using the old name, and dropping it would fail validation and silently reset
 * the parent's contacts. Rewritten on the next save, so this is a one-way ramp.
 */
function migrateContact(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  // `in` narrows `value` here, so `phone` is readable without a cast.
  if ('target' in value || !('phone' in value)) return value;
  const { phone, ...rest } = value;
  return { ...rest, target: phone };
}

/*
 * Every section with a cross-field rule is written as a plain object *shape* first, then
 * refined. `configUpdateSchema` needs `.partial()`, which only a ZodObject has — a `.refine()`
 * returns something else. The refinements are not lost by patching: `ConfigManager.update()`
 * merges the patch field-by-field and then validates the **merged** config against
 * `configSchema` below, so a partial patch that would break one is still rejected. Checking a
 * patch in isolation could not do that anyway: a new `debounceMs` has to be compared against
 * the stored `recordThresholdMs`, which the patch does not carry.
 */
const contactShape = z.object({
  name: z.string().min(1).max(24),
  /** A phone number or a group id. Empty means "not yet assigned". */
  target: targetSchema,
  enabled: z.boolean(),
});

const contactSchema = z.preprocess(
  migrateContact,
  contactShape.refine((contact) => !contact.enabled || contact.target.length > 0, {
    error: 'an enabled contact must have a phone number or group',
    path: ['target'],
  }),
);

const systemSchema = z.object({
  hostname: z
    .string()
    .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i, 'must be a valid hostname label'),
  /** bcrypt hash, or "" before onboarding sets one. */
  adminPasswordHash: z.string(),
  configured: z.boolean(),
});

/** WPA2 takes a passphrase of at most 63 characters or the 64-hex-digit pre-shared key itself. */
export const WIFI_RAW_KEY = /^[0-9A-Fa-f]{64}$/;

/** The length ceiling for a typed passphrase; the raw key is the one allowed exception. */
export const WIFI_PASSPHRASE_MAX = 63;

/** Whether a Wi-Fi password is storable: "" (open or unset), up to 63 characters, or a raw key. */
export function isWifiPassword(value: string): boolean {
  return value.length <= WIFI_PASSPHRASE_MAX || WIFI_RAW_KEY.test(value);
}

const wifiSchema = z.object({
  /** Empty until onboarding; 32 bytes is the 802.11 maximum. */
  ssid: z.string().max(32),
  /** "" means open or not yet set; otherwise see `isWifiPassword`. */
  password: z
    .string()
    .refine(isWifiPassword, 'must be at most 63 characters, or a 64-digit hex key'),
});

/**
 * The output chain has three stages, and only the first was ever being set.
 *
 * On the WM8960 the DAC feeds an analogue output PGA, which feeds a class-D amplifier with
 * its own gain. Measured on the real device 2026-08-17: `Playback` was at 0 dB while
 * `Speaker` sat at **−20 dB** and both class-D boosts at 0 — so the loudest the box could go
 * was 26 dB below what the hardware can do, and no amount of turning `speakerVolumePercent`
 * up could reach it. All three are exposed rather than pinned at maximum because the top of
 * the range is not automatically the right place: the boosts trade headroom for distortion on
 * a small speaker, so the useful setting is a judgement about a particular enclosure.
 *
 * Each maps to an ALSA control named by an environment variable, and every one of them is
 * **optional** — a plain USB adapter has no such controls, so an unset name means the stage
 * does not exist and is skipped. See `src/hal/gpioDriver.ts`.
 */
const audioSchema = z.object({
  /**
   * Digital DAC volume — `ALSA_MIXER_CONTROL`, `Playback` on the WM8960.
   *
   * One volume, not two. A second field, `maxVolumeCapPercent`, was meant as a ceiling a parent
   * set once; it was removed on 2026-08-17 because both sat behind the same save button, so
   * anyone who could raise the volume could raise the cap in the same click — a speed bump, not
   * a lock — and all it delivered was a save failing over a field the parent had not touched.
   * The ceiling that is actually load-bearing is `max(100)` here, which pins the top of the
   * range to whatever `amixer -M sset Playback 100%` means on the wired card. There is no
   * cross-field rule on this section, so no Shape/Schema split.
   */
  speakerVolumePercent: z.number().int().min(0).max(100),
  /**
   * Analogue output PGA — `ALSA_AMP_MIXER_CONTROL`, `Speaker` on the WM8960 (−73…+6 dB).
   *
   * Defaulted, like the two below, so a config.json written before these existed still parses.
   * A required field here would drop every installed device back into onboarding and cost a
   * parent their contacts — see the "quiet-hours timezone" block in `config.test.ts`.
   */
  ampVolumePercent: z.number().int().min(0).max(100).default(100),
  /** Class-D DC boost — `ALSA_AMP_DC_MIXER_CONTROL`, `Speaker DC`. 0-5, not a percentage. */
  ampBoostDc: z.number().int().min(0).max(5).default(5),
  /** Class-D AC boost — `ALSA_AMP_AC_MIXER_CONTROL`, `Speaker AC`. Normally equal to DC. */
  ampBoostAc: z.number().int().min(0).max(5).default(5),
  /**
   * Microphone preamp level, applied as `amixer -M sset <capture> <n>% cap`.
   *
   * **Not a "louder is better" knob.** Measured on the device 2026-09-06: SNR is flat within
   * ~2 dB across a 24 dB range of this control, because the preamp amplifies the noise by
   * exactly what it amplifies the voice. All the setting really decides is how much headroom is
   * left, and at 100 a real voice at a normal level clipped at 0 dBFS — as did room tone with
   * nobody speaking. Level is recovered afterwards by `speechnorm` in `CAPTURE_FILTER_CHAIN`,
   * which does it *after* the noise has been filtered out instead of before.
   *
   * 65 leaves roughly 10 dB of headroom for a child who leans in or shouts. See
   * `docs/audio-quality.md` for the measured mapping to dB.
   */
  micGainPercent: z.number().int().min(0).max(100),
  /**
   * Filter the microphone before encoding — high-pass, denoise, then normalise.
   *
   * A switch rather than a tunable chain: the chain is a measured result, not a preference, and
   * a free-text filter string in a config a parent can edit is a way to make the box silently
   * stop recording. Off restores the raw transcode, which is what makes an A/B possible on a
   * real device without a rebuild.
   */
  enhanceCapture: z.boolean().default(true),
  /**
   * Normalise arriving notes to a common loudness on decode.
   *
   * Off is the old behaviour, where a quiet sender and a loud one arrived 18 dB apart and the
   * child had no way to compensate.
   */
  normalisePlayback: z.boolean().default(true),
  /** Bounds a stuck button so it cannot fill the RAM disk. */
  maxRecordingSeconds: z.number().int().min(1).max(120),
});

/** How many quiet windows a box can hold: the night, and a nap or two. */
export const MAX_QUIET_SLOTS = 3;

/** One quiet window. May wrap past midnight (20:00 -> 07:00); see src/core/quietHours.ts. */
const quietSlotSchema = z.object({
  enabled: z.boolean(),
  startTime: timeOfDaySchema,
  endTime: timeOfDaySchema,
});

/**
 * Reads the single-window shape (`enabled`, `startTime`, `endTime` beside `timezone`) as one slot.
 *
 * Every box before multiple windows has that shape on its card, and failing to parse it would fall
 * back to the defaults and boot into onboarding. Rewritten on the next save, like `migrateContact`.
 */
function migrateQuietHours(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if ('slots' in value || !('startTime' in value) || !('endTime' in value)) return value;
  // `in` narrows `value`, so the times are readable without a cast; `enabled` may be absent.
  const { startTime, endTime, ...rest } = value;
  const { enabled, ...others } = { enabled: false, ...rest };
  return { ...others, slots: [{ enabled, startTime, endTime }] };
}

const quietHoursShape = z.object({
  /**
   * The zone every slot's times are read in — **not** the device clock's. One zone for all of
   * them: they describe one room.
   *
   * Defaulted rather than required so a config.json written before this field existed still
   * parses. An unparseable config falls back to the defaults in RAM and boots into
   * onboarding, which for an installed device means losing a parent's contacts to a schema
   * addition. Locked by the "quiet-hours timezone" block in `config.test.ts`.
   */
  timezone: timeZoneSchema,
  /** Up to {@link MAX_QUIET_SLOTS} windows; the box is quiet while any enabled one is open. */
  slots: z.array(quietSlotSchema).max(MAX_QUIET_SLOTS),
});

const quietHoursSchema = z.preprocess(migrateQuietHours, quietHoursShape);

/**
 * Button press timings (PRODUCT.md §1, §5).
 *
 * Configurable because the right values are a feel judgement that depends on the child and
 * the switches, and finding them by editing source and rebuilding is far too slow. These are
 * the defaults; the admin panel can adjust them live.
 *
 * `prefault({})` rather than `default({})` on the section below is deliberate — Zod's
 * `.default()` substitutes the literal value *without* parsing it, so `{}` would come back
 * empty and leave every timing undefined. `prefault` runs it through the schema, so the
 * field defaults here are the single source of truth and an existing config.json written
 * before this section existed still loads.
 */
const buttonTimingsShape = z.object({
  /** Presses shorter than this are contact bounce or an accidental brush. */
  debounceMs: z.number().int().min(0).max(2000).default(60),
  /**
   * At or beyond this, the microphone opens: the "pop" plays and capture starts behind it.
   *
   * **This is how long the child waits for the bip**, which is why it is short. It is not the
   * tap/hold boundary any more — that is `recordThresholdMs + minRecordingMs`, because a take
   * carrying less than `minRecordingMs` of audio is treated as a tap (see `buttonInterpreter`).
   * Lowering it makes the bip prompter and costs nothing else; the old 500 ms value was chosen
   * when this single number had to serve both jobs.
   */
  recordThresholdMs: z.number().int().min(100).max(10_000).default(150),
  /**
   * The least *actual audio* a take must carry to be a message rather than a tap.
   *
   * Distinct from the threshold above, and the second half of the tap/hold boundary: with the
   * defaults, a press under 1150 ms plays the waiting queue and one over it sends. Measured as
   * held time, in `buttonInterpreter`; whether the microphone then actually delivered is a
   * separate question, answered by `MIN_USABLE_AUDIO_MS` in `deviceController`.
   *
   * **Raised from 500 ms to 1000 ms on 2026-09-08**, after a child playing with the buttons
   * sent a stream of empty notes: half a second is inside what a toddler produces by pressing
   * things, and every one of those arrives on a parent's phone as a real message. A full
   * second has to be held on purpose, and still fits a one-word "hola". The cost is that a
   * very short word is now a tap, which answers with the "oops" rather than sending — a
   * refusal the child can hear and repeat, where a silent empty send is one nobody notices.
   */
  minRecordingMs: z.number().int().min(0).max(10_000).default(1000),
  /**
   * How long after release a recording stays open, waiting to be continued.
   *
   * Small hands slip. Without this, a grip that fails mid-sentence ships half a message
   * and the child has no way to carry on. Pressing the same button again inside this
   * window resumes the *same* take rather than starting a new one. The cost is that every
   * message sends this much later, so it is deliberately short. 0 disables it entirely:
   * the recording commits the instant the button comes up.
   */
  resumeGraceMs: z.number().int().min(0).max(3000).default(400),
  /** How long Button 1 + Button 3 must be held together to toggle silent mode. */
  silentComboMs: z.number().int().min(500).max(15_000).default(3000),
});

const buttonTimingsSchema = buttonTimingsShape
  .prefault({})
  .refine((timings) => timings.debounceMs < timings.recordThresholdMs, {
    // Without a gap between them there is no tap, so playing a message becomes impossible.
    error: 'debounceMs must be less than recordThresholdMs, or tapping to play is unreachable',
    path: ['debounceMs'],
  });

/**
 * How the device behaves as a WhatsApp participant, as opposed to as a device.
 *
 * `prefault({})` for the same reason as the timings above: devices already have a config.json
 * written before this section existed, and a required section would fail validation and reset
 * a parent's contacts.
 */
const whatsappShape = z.object({
  /**
   * Send a read receipt when the child plays a message.
   *
   * On by default: the two ticks turning blue is how the person who recorded it learns their
   * message landed, and on a device with no screen there is nothing else to tell them. It is
   * optional because it also reports *when* a small child is at the box, which some parents
   * will reasonably not want to broadcast — and because a grandparent watching for blue ticks
   * that never come is its own kind of unhappiness.
   *
   * Off does not queue receipts for later. Nothing is sent, ever, for those messages.
   */
  markPlayedAsRead: z.boolean().default(true),
});

const whatsappSchema = whatsappShape.prefault({});

/**
 * What the box is allowed to do, as opposed to how it does it.
 *
 * `prefault({})` for the same reason as the two sections above: an installed device already
 * has a config.json written before this section existed, and a required section would fail
 * validation and drop that device back into onboarding without its contacts.
 */
const modeShape = z.object({
  /**
   * Receive-only: notes still arrive and still play, and nothing is ever sent.
   *
   * The box a grandparent keeps on their sideboard, or a child who is not ready to be heard
   * by everyone on the other end of three buttons — the point is that the gesture that sends
   * is *structurally* unavailable, not that a parent remembers to ask nobody to use it.
   *
   * Hold is not silently ignored, which would leave a child pressing harder at a box that
   * looks broken. It is refused out loud: the "oops" plays where the "pop" would have, and
   * the microphone never opens. `tap to play` is untouched, so the half of the device that
   * still works is exactly the half a read-only box is for.
   *
   * Read receipts are *not* covered by this. Whether playing a note reports back upstream is
   * `whatsapp.markPlayedAsRead`, a separate decision a parent makes about privacy rather than
   * about what the buttons do.
   */
  readOnly: z.boolean().default(false),
});

const modeSchema = modeShape.prefault({});

export const configSchema = z.object({
  version: z.literal(1),
  system: systemSchema,
  wifi: wifiSchema,
  contacts: z.object({
    button1: contactSchema,
    button2: contactSchema,
    button3: contactSchema,
  }),
  audio: audioSchema,
  quietHours: quietHoursSchema,
  buttons: buttonTimingsSchema,
  whatsapp: whatsappSchema,
  mode: modeSchema,
});

export type DeviceConfig = z.infer<typeof configSchema>;
export type ContactConfig = z.infer<typeof contactSchema>;
export type AudioConfig = z.infer<typeof audioSchema>;
export type QuietHoursConfig = z.infer<typeof quietHoursSchema>;
export type QuietSlot = z.infer<typeof quietSlotSchema>;
export type ButtonTimings = z.infer<typeof buttonTimingsSchema>;
export type WhatsAppConfig = z.infer<typeof whatsappSchema>;
export type ModeConfig = z.infer<typeof modeSchema>;

/** The shipped timings, derived from the schema so they cannot drift out of step. */
export const DEFAULT_BUTTON_TIMINGS: ButtonTimings = buttonTimingsSchema.parse(undefined);

/**
 * What the admin API accepts: **any subset of any mutable section, to any depth.** `version`
 * and `system.adminPasswordHash` are deliberately absent — they are not client-editable.
 *
 * Partial all the way down, uniformly. It used to be uneven — `system`, `wifi` and `contacts`
 * took a patch while `audio`, `quietHours` and `buttons` demanded every field — which meant a
 * form sending one timing got a 400 listing everything it forgot, for no reason a caller could
 * infer. `mergeConfig` has always merged field-by-field, so the plumbing never needed the
 * stricter shape; only this schema did.
 *
 * Cross-field rules still hold. They live on the refined schemas above and run against the
 * **merged** config in `ConfigManager.save()`, which is the only place they can run correctly:
 * a patch raising `debounceMs` has to be compared against the stored `recordThresholdMs`, and
 * the patch does not carry it.
 */
const contactPatchSchema = z.preprocess(migrateContact, contactShape.partial());

export const configUpdateSchema = z
  .object({
    system: systemSchema.pick({ hostname: true }).partial(),
    wifi: wifiSchema.partial(),
    contacts: z
      .object({
        button1: contactPatchSchema,
        button2: contactPatchSchema,
        button3: contactPatchSchema,
      })
      .partial(),
    audio: audioSchema.partial(),
    quietHours: z.preprocess(migrateQuietHours, quietHoursShape.partial()),
    buttons: buttonTimingsShape.partial(),
    whatsapp: whatsappShape.partial(),
    mode: modeShape.partial(),
  })
  .partial();

export type ConfigUpdate = z.infer<typeof configUpdateSchema>;

/** Normalises a configured target into the JID Baileys expects. "" if unusable. */
export function toJid(target: string): string {
  return parseTarget(target)?.jid ?? '';
}

export type ResolvedContact = {
  readonly key: ButtonKey;
  readonly index: ButtonIndex;
  readonly contact: ContactConfig;
  readonly jid: string;
  readonly kind: TargetKind;
};

/**
 * The contacts that may send to and receive from this device.
 *
 * This is the whitelist. Anything not in it is dropped — a toddler must not be reachable by
 * strangers, and that includes groups nobody deliberately assigned.
 */
export function enabledContacts(config: DeviceConfig): ResolvedContact[] {
  return BUTTON_KEYS.flatMap((key) => {
    const contact = config.contacts[key];
    if (!contact.enabled) return [];
    const parsed = parseTarget(contact.target);
    if (!parsed) return [];
    return [{ key, index: buttonKeyToIndex(key), contact, jid: parsed.jid, kind: parsed.kind }];
  });
}

/** The two fields of a contact the duplicate rule reads; the panel's rows carry the same pair. */
export type ContactTargetView = { readonly target: string; readonly enabled: boolean };

/**
 * Each button whose contact is already on an earlier button, mapped to that earlier button.
 *
 * One button, one person or group. Two buttons on one chat leave an arriving note with no single
 * lamp to light, and a parent who did it meant to pick someone else. Compared on the resolved JID,
 * so `+1 555…` and `1555…` are the same person. Only enabled contacts count: a disabled one
 * reaches no one.
 *
 * Checked on save, never on load (`ConfigManager`): a file written before this rule existed must
 * still boot, or a duplicate would cost the parent every contact.
 */
export function duplicateTargets(
  contacts: Readonly<Record<ButtonKey, ContactTargetView>>,
): Map<ButtonKey, ButtonKey> {
  const firstByJid = new Map<string, ButtonKey>();
  const duplicates = new Map<ButtonKey, ButtonKey>();
  for (const key of BUTTON_KEYS) {
    const contact = contacts[key];
    if (!contact.enabled) continue;
    const jid = parseTarget(contact.target)?.jid;
    if (jid === undefined) continue;
    const first = firstByJid.get(jid);
    if (first === undefined) firstByJid.set(jid, key);
    else duplicates.set(key, first);
  }
  return duplicates;
}
