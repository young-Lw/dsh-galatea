import { openQQMusicBrowser } from './qq-music-web-browser.mjs';
import { observeQQMusicAccount } from './qq-music-web-evidence.mjs';

const CHECK_RESULTS = new Set(['unverified', 'verified', 'blocked', 'error']);
const WINDOW_LIFETIME_MS = 15 * 60_000;

// This session provides a view of the official webpage only. The verified flag
// has no path to the account store, music provider, or model tools.
export class QQMusicWebLogin {
  #attempt;
  #state = 'idle';
  #disposed = false;

  constructor({ launch = openQQMusicBrowser, timeoutMs = WINDOW_LIFETIME_MS } = {}) {
    this.launch = launch;
    this.timeoutMs = timeoutMs;
  }

  status() {
    return {
      state: this.#state,
      windowOpen: Boolean(this.#attempt && !this.#attempt.closing),
    };
  }

  #finish(attempt, state) {
    if (this.#attempt !== attempt) return;
    clearTimeout(attempt.expiry);
    this.#attempt = undefined;
    this.#state = state;
  }

  async open(preferredBrowser) {
    if (this.#disposed) return this.status();
    if (this.#attempt) {
      const attempt = this.#attempt;
      await attempt.opening;
      if (this.#attempt === attempt && !attempt.closing) {
        try { await attempt.browser?.focus?.(); } catch { /* Existing window can still be selected in the taskbar. */ }
      }
      return this.status();
    }

    const attempt = { abort: new AbortController() };
    this.#attempt = attempt;
    this.#state = 'open';
    attempt.expiry = setTimeout(() => { void this.close(); }, this.timeoutMs);
    attempt.expiry.unref();

    attempt.opening = Promise.resolve().then(async () => {
      try {
        const browser = await this.launch({
          observation: observeQQMusicAccount,
          signal: attempt.abort.signal,
          preferredBrowser,
          onClose: () => {
            attempt.browserEnded = true;
            if (attempt.browser) this.#finish(attempt, 'closed');
          },
        });
        if (this.#attempt !== attempt) {
          await browser.close();
          return;
        }
        if (attempt.browserEnded) {
          this.#finish(attempt, 'closed');
          return;
        }
        attempt.browser = browser;
      } catch {
        this.#finish(attempt, attempt.closing ? 'closed' : 'error');
      }
    });
    await attempt.opening;
    return this.status();
  }

  async check() {
    const attempt = this.#attempt;
    if (!attempt || attempt.closing) return this.status();
    await attempt.opening;
    if (this.#attempt !== attempt || !attempt.browser || attempt.closing) return this.status();

    attempt.checking ??= Promise.resolve().then(async () => {
      try {
        const result = await attempt.browser.check();
        if (this.#attempt === attempt && !attempt.closing) {
          this.#state = CHECK_RESULTS.has(result) ? result : 'error';
        }
      } catch {
        if (this.#attempt === attempt && !attempt.closing) this.#state = 'error';
      } finally {
        attempt.checking = undefined;
      }
    });
    await attempt.checking;
    return this.status();
  }

  async close() {
    const attempt = this.#attempt;
    if (!attempt) return this.status();
    attempt.closing ??= Promise.resolve().then(async () => {
      if (!attempt.browser) attempt.abort.abort();
      await attempt.opening;
      try {
        await attempt.browser?.close();
        this.#finish(attempt, 'closed');
      } catch {
        if (this.#attempt === attempt) {
          attempt.closing = undefined;
          this.#state = 'error';
        }
      }
    });
    await attempt.closing;
    return this.status();
  }

  async dispose() {
    this.#disposed = true;
    await this.close();
  }
}
