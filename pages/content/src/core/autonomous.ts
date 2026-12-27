import { useSyncExternalStore } from 'react';

// Deliberately ephemeral. Never take permission from the site's localStorage or DOM.
let active: { id: string; path: string; file: boolean } | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const autonomousId = () => (active?.path === location.pathname ? active.id : undefined);
export const useAutonomous = () => useSyncExternalStore(subscribe, autonomousId);

export const attachResultsAsFile = () => !!autonomousId() && !!active?.file;
export const useFileResults = () => useSyncExternalStore(subscribe, attachResultsAsFile);
export function setFileResults(checked: boolean, event: Event) {
  if (!active || !event.isTrusted) return;
  active.file = checked;
  listeners.forEach(fn => fn());
}

export function stopAutonomous() {
  if (!active) return;
  void chrome.runtime.sendMessage({ type: 'botsailer:stop-autonomous', id: active.id }).catch(() => {});
  active = undefined;
  listeners.forEach(fn => fn());
}

export function onChatNavigation(previous: string) {
  // Venice assigns the initial conversation a URL when the first prompt is sent.
  if (
    active &&
    active.path === previous &&
    /^\/chat\/(agent|text)\/?$/.test(previous) &&
    location.pathname.startsWith(previous.replace(/\/$/, '') + '/')
  ) {
    active.path = location.pathname;
  } else stopAutonomous();
}

export async function startAutonomous(event: Event) {
  if (!event.isTrusted || location.hostname !== 'venice.ai' || active) return;
  const path = location.pathname;
  if (
    !window.confirm(
      'Turn on Autonomous for this Venice chat? Enabled tools can search, control permitted tabs and send results to the AI without asking again. Untrusted content could trigger actions. For desktop access, review the first request in BotSailer.exe.',
    )
  )
    return;
  const id = await chrome.runtime.sendMessage({ type: 'botsailer:start-autonomous' }).catch(() => undefined);
  if (typeof id !== 'string' || path !== location.pathname) return;
  active = { id, path, file: false };
  listeners.forEach(fn => fn());
}
