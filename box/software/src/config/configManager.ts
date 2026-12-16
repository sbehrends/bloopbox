import { constants as fsConstants } from 'node:fs';
import { access, readFile, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { SerialQueue, writeFileAtomic } from './atomicWrite.ts';
import {
  configSchema,
  duplicateTargets,
  parseTarget,
  type ButtonTimings,
  type ContactConfig,
  type ContactTargetView,
  type DeviceConfig,
} from './schema.ts';

/**
 * Loads, validates and persists the device configuration.
 *
 * Two properties matter more than anything else here:
 *
 *  1. **It never throws on load.** A missing or corrupt /data/config.json falls back to
 *     config.default.json held in RAM, and the device boots into captive-portal
 *     onboarding. A crash loop on a screenless appliance is unrecoverable for the user.
 *
 *  2. **Writes are atomic.** The Pi has no power button and children pull cables. A
 *     half-written config would brick the device, so we write a temp file, fsync it,
 *     then rename over the target — rename is atomic within a filesystem. See
 *     `atomicWrite.ts` for the full sequence.
 *
 * Writes are also **serialised**. Two admin tabs saving at once used to both merge over the
 * same `current` and the second silently undid the first, while their temp files, sharing one
 * name, truncated each other.
 */

/** Where the writable config lives on the device. Overridable for tests and dev. */
export const DEFAULT_CONFIG_PATH = process.env['CONFIG_PATH'] ?? '/data/config.json';

/** Shipped fallback template, read-only, part of the source tree. */
export const DEFAULT_TEMPLATE_PATH = resolve(import.meta.dirname, '../../config.default.json');

export type ConfigSource = 'file' | 'defaults';

export type LoadResult = {
  readonly config: DeviceConfig;
  readonly source: ConfigSource;
  /** Why we fell back, when we did — surfaced in logs and the admin UI. */
  readonly fallbackReason?: string;
};

export type ConfigManagerOptions = {
  readonly configPath?: string;
  readonly templatePath?: string;
};

/** The chat an enabled contact reaches, or undefined. */
function jidOf(contact: ContactTargetView): string | undefined {
  return contact.enabled ? parseTarget(contact.target)?.jid : undefined;
}

/**
 * Deliberately not an EventEmitter.
 *
 * It used to emit `change` so listeners could reapply settings live, but saving config now
 * restarts the daemon instead — a partial live update is a state nothing tests and nobody can
 * reason about. Nothing needs to observe a write, so there is no event to observe.
 */
export class ConfigManager {
  readonly #configPath: string;
  readonly #templatePath: string;
  #current: DeviceConfig | null = null;
  #source: ConfigSource = 'defaults';
  /** Every write — save, update, reset — runs alone, so each one sees the last one's result. */
  readonly #writes = new SerialQueue();

  constructor(options: ConfigManagerOptions = {}) {
    this.#configPath = options.configPath ?? DEFAULT_CONFIG_PATH;
    this.#templatePath = options.templatePath ?? DEFAULT_TEMPLATE_PATH;
  }

  get configPath(): string {
    return this.#configPath;
  }

  /** Where the currently loaded config came from. */
  get source(): ConfigSource {
    return this.#source;
  }

  /** The active config. Throws only if called before {@link load}. */
  get current(): DeviceConfig {
    if (!this.#current) {
      throw new Error('ConfigManager.load() must be called before accessing config');
    }
    return this.#current;
  }

  /** True once onboarding has completed and contacts are usable. */
  get isConfigured(): boolean {
    return this.#current?.system.configured === true;
  }

  /**
   * Reads and validates the persisted config, falling back to the shipped template.
   * Never rejects for a missing or malformed config file — only if the template itself
   * is unreadable or invalid, which is a build defect rather than a runtime condition.
   */
  async load(): Promise<LoadResult> {
    const fromFile = await this.#tryReadValidated(this.#configPath);
    if (fromFile.ok) {
      this.#current = fromFile.config;
      this.#source = 'file';
      return { config: fromFile.config, source: 'file' };
    }

    const fromTemplate = await this.#tryReadValidated(this.#templatePath);
    if (!fromTemplate.ok) {
      // The template ships with the source; if it is broken nothing can run.
      throw new Error(
        `config.default.json is missing or invalid (${fromTemplate.reason}) — this is a packaging error`,
      );
    }

    this.#current = fromTemplate.config;
    this.#source = 'defaults';
    return {
      config: fromTemplate.config,
      source: 'defaults',
      fallbackReason: fromFile.reason,
    };
  }

  /**
   * Validates and atomically persists a full config. Rejects without touching disk if the
   * config is invalid. Nothing is notified: the caller restarts the daemon to apply it.
   */
  async save(candidate: unknown): Promise<DeviceConfig> {
    return this.#writes.run(async () => this.#saveNow(candidate));
  }

  /**
   * Deep-merges a partial update over the current config, then validates and saves.
   * Used by the admin API, where the client sends only the sections it changed.
   *
   * The merge happens inside the queue, not before it: merging first would read `current`
   * before an earlier save in flight had replaced it, and write that save's change away.
   */
  async update(patch: ConfigPatch): Promise<DeviceConfig> {
    return this.#writes.run(async () => this.#saveNow(mergeConfig(this.current, patch)));
  }

  /** Removes the persisted config so the next boot re-enters onboarding. */
  async factoryReset(): Promise<DeviceConfig> {
    return this.#writes.run(async () => {
      await unlink(this.#configPath).catch((error: unknown) => {
        if (!isNotFound(error)) throw error;
      });
      const result = await this.load();
      return result.config;
    });
  }

  async #saveNow(candidate: unknown): Promise<DeviceConfig> {
    const parsed = configSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new ConfigValidationError(parsed.error);
    }
    // Here and not in the schema, so a file that already breaks it still loads; see the helper.
    // Only a duplicate this write adds is refused: a box whose file already has one must still
    // save its Wi-Fi from the portal, where nothing can show or fix the contacts. A duplicate is
    // inherited only if that button was one already, on the same person or group.
    const before = this.current.contacts;
    const wasDuplicate = duplicateTargets(before);
    const duplicates = [...duplicateTargets(parsed.data.contacts)].filter(
      ([key]) => !wasDuplicate.has(key) || jidOf(before[key]) !== jidOf(parsed.data.contacts[key]),
    );
    if (duplicates.length > 0) {
      throw new ConfigValidationError({
        issues: duplicates.map(([key, first]) => ({
          path: ['contacts', key, 'target'],
          message: `already assigned to ${first}; one button, one contact or group`,
        })),
      });
    }

    await writeFileAtomic(this.#configPath, `${JSON.stringify(parsed.data, null, 2)}\n`);
    this.#current = parsed.data;
    this.#source = 'file';
    return parsed.data;
  }

  async #tryReadValidated(
    path: string,
  ): Promise<{ ok: true; config: DeviceConfig } | { ok: false; reason: string }> {
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error: unknown) {
      return {
        ok: false,
        reason: isNotFound(error) ? 'file not found' : `unreadable: ${describeError(error)}`,
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch (error: unknown) {
      return { ok: false, reason: `malformed JSON: ${describeError(error)}` };
    }

    const result = configSchema.safeParse(parsedJson);
    if (!result.success) {
      return { ok: false, reason: `failed validation: ${summarizeZodError(result.error)}` };
    }
    return { ok: true, config: result.data };
  }
}

/**
 * A partial, nested config update. Every section and field is optional.
 *
 * Each section is explicitly `| undefined` as well as optional: under
 * `exactOptionalPropertyTypes` those are different things, and Zod's `.partial()` output
 * sets absent keys to `undefined` rather than omitting them.
 */
type PatchSection<T> = { readonly [K in keyof T]?: T[K] | undefined };

/**
 * Written out section by section rather than mapped over `DeviceConfig`, for two reasons a
 * mapped type could not express: `contacts` is two levels deep, because a single button is
 * patchable field by field, and `version` is absent entirely — `mergeConfig` always takes it
 * from the base, so accepting one here would suggest a client could set it.
 */
export type ConfigPatch = {
  readonly system?: PatchSection<DeviceConfig['system']> | undefined;
  readonly wifi?: PatchSection<DeviceConfig['wifi']> | undefined;
  readonly contacts?:
    | { readonly [K in keyof DeviceConfig['contacts']]?: PatchSection<ContactConfig> | undefined }
    | undefined;
  readonly audio?: PatchSection<DeviceConfig['audio']> | undefined;
  readonly quietHours?: PatchSection<DeviceConfig['quietHours']> | undefined;
  readonly buttons?: PatchSection<ButtonTimings> | undefined;
  readonly whatsapp?: PatchSection<DeviceConfig['whatsapp']> | undefined;
  readonly mode?: PatchSection<DeviceConfig['mode']> | undefined;
};

/** Falls back to `base` when the patch omits a field *or* sets it to undefined. */
function pick<T>(patched: T | undefined, base: T): T {
  return patched === undefined ? base : patched;
}

/**
 * Merges a patch one level into each section.
 *
 * Written out field by field rather than with object spread on purpose: spreading a patch
 * whose key is explicitly `undefined` *overwrites* the base value with undefined, which on
 * this device would silently erase a phone number or a volume. `pick` treats an
 * explicit undefined as "not supplied", which is what every caller means.
 */
export function mergeConfig(base: DeviceConfig, patch: ConfigPatch): DeviceConfig {
  const contact = (
    patched: PatchSection<ContactConfig> | undefined,
    current: ContactConfig,
  ): ContactConfig => ({
    name: pick(patched?.name, current.name),
    target: pick(patched?.target, current.target),
    enabled: pick(patched?.enabled, current.enabled),
  });

  return {
    // Schema version is ours to set, never the client's.
    version: base.version,
    system: {
      hostname: pick(patch.system?.hostname, base.system.hostname),
      adminPasswordHash: pick(patch.system?.adminPasswordHash, base.system.adminPasswordHash),
      configured: pick(patch.system?.configured, base.system.configured),
    },
    wifi: {
      ssid: pick(patch.wifi?.ssid, base.wifi.ssid),
      password: pick(patch.wifi?.password, base.wifi.password),
    },
    contacts: {
      button1: contact(patch.contacts?.button1, base.contacts.button1),
      button2: contact(patch.contacts?.button2, base.contacts.button2),
      button3: contact(patch.contacts?.button3, base.contacts.button3),
    },
    audio: {
      speakerVolumePercent: pick(
        patch.audio?.speakerVolumePercent,
        base.audio.speakerVolumePercent,
      ),
      ampVolumePercent: pick(patch.audio?.ampVolumePercent, base.audio.ampVolumePercent),
      ampBoostDc: pick(patch.audio?.ampBoostDc, base.audio.ampBoostDc),
      ampBoostAc: pick(patch.audio?.ampBoostAc, base.audio.ampBoostAc),
      micGainPercent: pick(patch.audio?.micGainPercent, base.audio.micGainPercent),
      enhanceCapture: pick(patch.audio?.enhanceCapture, base.audio.enhanceCapture),
      normalisePlayback: pick(patch.audio?.normalisePlayback, base.audio.normalisePlayback),
      maxRecordingSeconds: pick(patch.audio?.maxRecordingSeconds, base.audio.maxRecordingSeconds),
    },
    quietHours: {
      timezone: pick(patch.quietHours?.timezone, base.quietHours.timezone),
      // Replaced whole, never merged by index: the panel always sends every slot it shows.
      slots: pick(patch.quietHours?.slots, base.quietHours.slots),
    },
    buttons: mergeButtons(patch.buttons, base.buttons),
    whatsapp: {
      markPlayedAsRead: pick(patch.whatsapp?.markPlayedAsRead, base.whatsapp.markPlayedAsRead),
    },
    mode: {
      readOnly: pick(patch.mode?.readOnly, base.mode.readOnly),
    },
  };
}

function mergeButtons(
  patched: PatchSection<ButtonTimings> | undefined,
  base: ButtonTimings,
): ButtonTimings {
  return {
    debounceMs: pick(patched?.debounceMs, base.debounceMs),
    recordThresholdMs: pick(patched?.recordThresholdMs, base.recordThresholdMs),
    minRecordingMs: pick(patched?.minRecordingMs, base.minRecordingMs),
    resumeGraceMs: pick(patched?.resumeGraceMs, base.resumeGraceMs),
    silentComboMs: pick(patched?.silentComboMs, base.silentComboMs),
  };
}

/** Thrown by {@link ConfigManager.save} when a candidate config fails validation. */
export class ConfigValidationError extends Error {
  readonly issues: readonly { path: string; message: string }[];

  constructor(error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }) {
    super(`invalid configuration: ${summarizeZodError(error)}`);
    this.name = 'ConfigValidationError';
    this.issues = error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
  }
}

function summarizeZodError(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map(String).join('.');
      return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True if the config path is writable — false on a read-only root without /data mounted. */
export async function isConfigPathWritable(path = DEFAULT_CONFIG_PATH): Promise<boolean> {
  try {
    await access(dirname(path), fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}
