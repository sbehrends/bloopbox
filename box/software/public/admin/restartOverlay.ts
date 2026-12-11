import { element } from '../shared/dom.ts';
import { waitForRestart } from './restartWatch.ts';

/**
 * Covers the panel while the box restarts to apply a save.
 *
 * Every save restarts the daemon, and a page left live meanwhile lets a parent keep editing forms
 * whose server is gone. The overlay takes the page out of reach (`inert`) until the box answers
 * again, then reloads so every field shows what was persisted. If the box never comes back it
 * says so, with a way to try again, rather than spinning for ever.
 */
export function showRestarting(): void {
  if (document.querySelector('.restart-overlay')) return;

  const main = document.querySelector('main');
  if (main) main.inert = true;

  const overlay = element('div', 'restart-overlay');
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-live', 'assertive');

  const panel = element('div', 'restart-panel');
  const spinner = element('div', 'restart-spinner');
  spinner.setAttribute('aria-hidden', 'true');
  const title = element('h2', undefined, 'Applying your settings');
  const detail = element(
    'p',
    undefined,
    'The box is restarting. This page reloads by itself when it is back — usually in a few seconds.',
  );
  panel.append(spinner, title, detail);
  overlay.append(panel);
  document.body.append(overlay);

  void (async (): Promise<void> => {
    const outcome = await waitForRestart({
      probe: async () => (await fetch('/api/status', { cache: 'no-store' })).ok,
      sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      now: () => Date.now(),
    });
    if (outcome === 'back') {
      window.location.reload();
      return;
    }
    spinner.remove();
    title.textContent = 'The box has not come back';
    detail.textContent =
      'It may still be starting. Check that it is plugged in and on the same Wi-Fi, then try again.';
    const retry = element('button', 'primary', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => window.location.reload());
    panel.append(retry);
    retry.focus();
  })();
}
