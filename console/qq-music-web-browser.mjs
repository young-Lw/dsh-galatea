import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const QQ_MUSIC_ORIGIN = "https://y.qq.com";
const PROFILE_PREFIX = "whale-qq-music-web-";
const PIPE_MAX_BYTES = 1024 * 1024;
const COMMAND_TIMEOUT = 6000;
const BROWSER_DIRECTORIES = {
  chrome: ["Google", "Chrome", "Application", "chrome.exe"],
  edge: ["Microsoft", "Edge", "Application", "msedge.exe"],
};

export function qqMusicRequesterBrowser(userAgent, clientBrands) {
  if (typeof userAgent !== "string" || /\b(?:Mobile|Android|iPhone|iPad)\b/iu.test(userAgent)) return;
  if (/\bEdg\/\d/u.test(userAgent)) return "edge";
  if (/\b(?:OPR|Vivaldi|Brave|YaBrowser|QQBrowser|HeadlessChrome)\//u.test(userAgent)) return;
  if (typeof clientBrands === "string" && clientBrands.trim()) {
    if (/"Microsoft Edge"\s*;\s*v=/u.test(clientBrands)) return "edge";
    if (/"Google Chrome"\s*;\s*v=/u.test(clientBrands)) return "chrome";
    return;
  }
  if (/\bChrome\/\d/u.test(userAgent)) return "chrome";
}

export function findQQMusicBrowser({
  preferredBrowser, env = process.env, exists = existsSync, platform = process.platform,
} = {}) {
  if (platform !== "win32") throw new Error("BROWSER_UNAVAILABLE");
  const roots = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA];
  const browsers = preferredBrowser === "edge" ? ["edge", "chrome"] : ["chrome", "edge"];
  for (const browser of browsers) {
    for (const root of roots) {
      if (typeof root !== "string" || !/^[A-Z]:[\\/]/iu.test(root)) continue;
      const executable = path.win32.join(root, ...BROWSER_DIRECTORIES[browser]);
      if (exists(executable)) return executable;
    }
  }
  throw new Error("BROWSER_UNAVAILABLE");
}

// The browser protocol stays between this process and its own browser child.
// Commands and events are NUL-delimited, including when a message spans chunks.
function privatePipe(child, onEvent) {
  const input = child.stdio[3];
  const output = child.stdio[4];
  const pending = new Map();
  let nextId = 0;
  let unread = Buffer.alloc(0);
  let stopped = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    unread = Buffer.alloc(0);
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer);
      reject(new Error("BROWSER_PIPE_CLOSED"));
    }
    pending.clear();
    input.destroy();
    output.destroy();
    onEvent(null);
  }

  function command(method, params = {}, sessionId, timeout = COMMAND_TIMEOUT) {
    if (stopped) return Promise.reject(new Error("BROWSER_PIPE_CLOSED"));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("BROWSER_PIPE_TIMEOUT"));
      }, timeout);
      pending.set(id, { timer, resolve, reject });
      input.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }

  input.on("error", stop);
  output.on("error", stop);
  output.on("end", stop);
  output.on("data", (chunk) => {
    if (stopped) return;
    if (unread.length + chunk.length > PIPE_MAX_BYTES) return stop();
    unread = Buffer.concat([unread, chunk]);
    let end;
    while ((end = unread.indexOf(0)) !== -1) {
      const frame = unread.subarray(0, end);
      unread = unread.subarray(end + 1);
      let message;
      try {
        message = JSON.parse(frame.toString("utf8"));
      } catch {
        return stop();
      }
      if (!message || typeof message !== "object") return stop();
      if (message.id === undefined) {
        onEvent(message);
        if (stopped) return;
        continue;
      }
      const response = pending.get(message.id);
      if (!response) continue;
      pending.delete(message.id);
      clearTimeout(response.timer);
      if (message.error) response.reject(new Error("BROWSER_COMMAND_FAILED"));
      else response.resolve(message.result);
    }
  });
  return { command, stop };
}

async function removeProfile(root, profile) {
  try {
    // Only remove the disposable directory made by this launch, never a user
    // profile or a junction that has replaced the disposable directory.
    if (path.dirname(profile) !== root || !path.basename(profile).startsWith(PROFILE_PREFIX)) return;
    if (await realpath(profile) !== profile) return;
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  } catch {
    // A directory still held open by the OS is never reused on a later launch.
  }
}

function reviewExpression(observation) {
  if (typeof observation !== "function") throw new Error("BROWSER_REVIEW_UNAVAILABLE");
  return `(async () => {
    try {
      if (window !== window.top || location.origin !== "${QQ_MUSIC_ORIGIN}") return "blocked";
      const current = document;
      const result = await (${observation.toString()})();
      if (location.origin !== "${QQ_MUSIC_ORIGIN}" || document !== current) return "blocked";
      return ["verified", "unverified", "blocked", "error"].includes(result) ? result : "unverified";
    } catch { return "unverified"; }
  })()`;
}

/**
 * Create one normal, visible browser window with a disposable profile.
 * observation is internal console code that returns a status, never page data.
 */
export async function openQQMusicBrowser({ onClose = () => {}, observation, signal, preferredBrowser } = {}) {
  const executable = findQQMusicBrowser({ preferredBrowser });
  const expression = reviewExpression(observation);
  signal?.throwIfAborted();
  const root = await realpath(os.tmpdir());
  const profile = await mkdtemp(path.join(root, PROFILE_PREFIX));
  let child;
  try {
    signal?.throwIfAborted();
    child = spawn(executable, [
      `--user-data-dir=${profile}`,
      "--remote-debugging-pipe",
      "--no-startup-window",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-mode",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
    ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  } catch (error) {
    await removeProfile(root, profile);
    throw error;
  }

  let targetSession;
  let closing;
  let ended = false;
  let reportedClose = false;
  let cleanedUp;
  const exit = new Promise((resolve) => {
    const finish = () => {
      ended = true;
      resolve();
    };
    child.once("exit", finish);
    child.once("error", finish);
  });

  const pipe = privatePipe(child, (event) => {
    if (!event ||
        (event.method === "Inspector.detached" && event.sessionId === targetSession) ||
        (event.method === "Target.detachedFromTarget" && event.params?.sessionId === targetSession)) {
      void close();
    }
  });

  function close() {
    closing ??= Promise.resolve().then(async () => {
      try {
        if (!ended) {
          try {
            await pipe.command("Browser.close", {}, undefined, 1000);
          } catch {
            // Pipe disconnection also causes the dedicated browser to exit.
          }
          pipe.stop();
          if (!ended) {
            const timer = setTimeout(() => { if (!ended) child.kill(); }, 1500);
            let deadline;
            const wait = new Promise((resolve) => { deadline = setTimeout(resolve, 3000); });
            try { await Promise.race([exit, wait]); } finally {
              clearTimeout(timer);
              clearTimeout(deadline);
            }
          }
        }
      } finally {
        pipe.stop();
        signal?.removeEventListener("abort", requestClose);
        if (!reportedClose) {
          reportedClose = true;
          try { onClose(); } catch { /* The owner cannot interrupt disposal. */ }
        }
        const cleanup = () => { cleanedUp ??= removeProfile(root, profile); return cleanedUp; };
        if (ended) await cleanup();
        else void exit.then(cleanup);
      }
    });
    return closing;
  }

  const requestClose = () => { void close(); };
  signal?.addEventListener("abort", requestClose, { once: true });
  if (signal?.aborted) requestClose();
  void exit.then(requestClose);

  async function focus() {
    if (!targetSession || closing || ended) return false;
    try {
      await pipe.command("Page.bringToFront", {}, targetSession, 1000);
      return !closing && !ended;
    } catch {
      return false;
    }
  }

  let frameId;
  try {
    const { targetId } = await pipe.command("Target.createTarget", { url: "about:blank", newWindow: true });
    ({ sessionId: targetSession } = await pipe.command("Target.attachToTarget", { targetId, flatten: true }));
    const { frameTree } = await pipe.command("Page.getFrameTree", {}, targetSession);
    frameId = frameTree.frame.id;
    // Capture the frame ID on the blank page. That avoids asking Chrome to
    // send complete target URLs, which can include transient sign-in data.
    const { errorText } = await pipe.command("Page.navigate", { url: `${QQ_MUSIC_ORIGIN}/` }, targetSession);
    if (errorText) throw new Error("BROWSER_PAGE_UNAVAILABLE");
    await focus();
    signal?.throwIfAborted();
    if (closing || ended) throw new Error("BROWSER_WINDOW_CLOSED");
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,
    focus,
    async check() {
      if (closing || ended) throw new Error("BROWSER_WINDOW_CLOSED");
      try {
        const { executionContextId } = await pipe.command("Page.createIsolatedWorld", {
          frameId,
          worldName: "whale-qq-music-account-review",
        }, targetSession);
        const { result, exceptionDetails } = await pipe.command("Runtime.evaluate", {
          contextId: executionContextId, expression, returnByValue: true, awaitPromise: true,
        }, targetSession);
        if (closing || ended) throw new Error("BROWSER_WINDOW_CLOSED");
        if (exceptionDetails) return "unverified";
        return ["verified", "unverified", "blocked", "error"].includes(result?.value) ? result.value : "unverified";
      } catch (error) {
        if (closing || ended) throw error;
        // Login can navigate the main frame while this check is in flight.
        return "unverified";
      }
    },
  };
}
