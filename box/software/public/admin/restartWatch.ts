/**
 * Waits for the box to restart after a save: down first, then back up.
 *
 * DOM-free, so the timing is tested in node (`src/tests/adminRestartWatch.test.ts`); the overlay
 * that shows it is `restartOverlay.ts`.
 *
 * Polling only for "up" used to reload the page against the *old* process when it had not exited
 * yet, leaving a page whose server vanished a moment later. So the watch first waits to see the
 * box go away, and only then for it to come back. If it never sees it go (a restart faster than one
 * poll), it carries on after `downWindowMs` as if it had.
 */

export type RestartWatchOptions = {
  /** Resolves true when the box answers, false or rejects when it does not. */
  readonly probe: () => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly intervalMs?: number;
  /** How long to look for the box going down before assuming it already came back. */
  readonly downWindowMs?: number;
  /** How long to wait for it to come back before giving up. */
  readonly upWindowMs?: number;
};

export const RESTART_POLL_MS = 500;
export const RESTART_DOWN_WINDOW_MS = 8_000;
/** A Pi 3B+ takes several seconds to start node; a minute leaves room for a slow card. */
export const RESTART_UP_WINDOW_MS = 60_000;

async function answers(probe: () => Promise<boolean>): Promise<boolean> {
  try {
    return await probe();
  } catch {
    return false;
  }
}

/** Resolves `back` once the box answers again after going away, or `gone` if it never does. */
export async function waitForRestart(options: RestartWatchOptions): Promise<'back' | 'gone'> {
  const interval = options.intervalMs ?? RESTART_POLL_MS;
  const downUntil = options.now() + (options.downWindowMs ?? RESTART_DOWN_WINDOW_MS);
  while (options.now() < downUntil && (await answers(options.probe))) {
    await options.sleep(interval);
  }

  const upUntil = options.now() + (options.upWindowMs ?? RESTART_UP_WINDOW_MS);
  for (;;) {
    if (await answers(options.probe)) return 'back';
    if (options.now() >= upUntil) return 'gone';
    await options.sleep(interval);
  }
}
