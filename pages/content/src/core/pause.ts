/**
 * setTimeout that keeps time in a background tab. After a few minutes there, Chrome runs a page's
 * chained timers only once a minute. The background worker's timers and messages are not slowed.
 */
export const pause = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
    if (!document.hidden) return;
    try {
      chrome.runtime.sendMessage({ type: 'botsailer:wait', ms }).then(
        () => resolve(),
        () => {},
      );
    } catch {
      // The extension was reloaded. The page timer still runs.
    }
  });

/** One polling step. Slower in the background, where each step is a message. */
export const pollPause = (ms: number): Promise<void> => pause(document.hidden ? Math.max(ms, 500) : ms);
