import { describe, expect, it } from 'vitest';
import {
  RESTART_DOWN_WINDOW_MS,
  RESTART_POLL_MS,
  RESTART_UP_WINDOW_MS,
  waitForRestart,
} from '../../public/admin/restartWatch.ts';

/**
 * The admin panel's wait for the box to restart after a save (PENDING: the panel must not stay
 * live while its server is gone). A virtual clock stands in for time: `sleep` only advances it.
 */
function rig(answersAt: (ms: number) => boolean | 'throw'): {
  readonly run: () => Promise<'back' | 'gone'>;
  readonly probes: () => number[];
} {
  let clock = 0;
  const seen: number[] = [];
  return {
    run: () =>
      waitForRestart({
        probe: () => {
          seen.push(clock);
          const answer = answersAt(clock);
          return answer === 'throw'
            ? Promise.reject(new Error('connection refused'))
            : Promise.resolve(answer);
        },
        sleep: (ms) => {
          clock += ms;
          return Promise.resolve();
        },
        now: () => clock,
      }),
    probes: () => seen,
  };
}

describe('waiting for the box to restart', () => {
  it('waits for the old process to go before taking an answer as the new one', async () => {
    // Still the old server for the first second, down for three, then back.
    const watch = rig((ms) => (ms < 1000 ? true : ms < 4000 ? 'throw' : true));

    expect(await watch.run()).toBe('back');
    // Reloading at the first answer would have landed on the process about to exit.
    expect(watch.probes().at(-1)).toBe(4000);
  });

  it('carries on if it never saw the box go down', async () => {
    const watch = rig(() => true);

    expect(await watch.run()).toBe('back');
    expect(watch.probes().at(-1)).toBeGreaterThanOrEqual(RESTART_DOWN_WINDOW_MS);
  });

  it('gives up once the box has stayed away for the whole window', async () => {
    const watch = rig(() => false);

    expect(await watch.run()).toBe('gone');
    const last = watch.probes().at(-1) ?? 0;
    expect(last).toBeGreaterThanOrEqual(RESTART_UP_WINDOW_MS);
    expect(last).toBeLessThan(RESTART_UP_WINDOW_MS + RESTART_POLL_MS * 2);
  });
});
