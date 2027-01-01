import { useSyncExternalStore } from 'react';
import { isNewChatPath } from './auto-instructions';
import { rememberOldCalls } from './fresh-calls';
import { sameChat } from './venice-turn';
import type { AdapterPlugin } from '../plugins/plugin-types';

type PluginWindow = Window & { pluginRegistry?: { getActivePlugin?: () => AdapterPlugin | null | undefined } };

const onVenice = location.hostname === 'venice.ai';
/** A new chat gets its own address moments after the first message. */
const NEW_ADDRESS_MS = 60_000;

/** The open chat. Some sites, such as Grok on X, only name it in the query. */
const CHAT_PARAMS = ['conversation', 'conversationId', 'chat', 'chatId', 'thread', 'c', 'id'];
function address(): string {
  if (onVenice) return location.pathname;
  const params = new URLSearchParams(location.search);
  const open = CHAT_PARAMS.filter(name => params.has(name)).map(name => `${name}=${params.get(name)}`);
  return location.pathname + (open.length ? '?' + open.join('&') : '');
}
export const isNewChatAddress = () => !address().includes('?') && isNewChatPath(location.pathname);

// Deliberately ephemeral. Never take permission from the site's localStorage or DOM.
let active: { id: string; path: string; file: boolean } | undefined;
/** When a message went out from a page that had no chat yet. */
let firstMessageAt = 0;
let watcher: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
export const subscribeAutonomous = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Whether the page still shows the chat Autonomous was turned on in. */
function isSameChat(): boolean {
  if (!active) return false;
  const now = address();
  if (now === active.path) return true;
  // The Venice adapter reports address changes itself.
  if (onVenice) return sameChat(active.path);
  if (Date.now() - firstMessageAt > NEW_ADDRESS_MS) return false;
  active.path = now;
  return true;
}
export const autonomousId = () => (active && isSameChat() ? active.id : undefined);
export const useAutonomous = () => useSyncExternalStore(subscribeAutonomous, autonomousId);

/** BotSailer or the user just sent a message from the message box. */
export function noteMessageSent(): void {
  if (active && isNewChatAddress()) firstMessageAt = Date.now();
}

// Opening another chat from the list also changes the address. Only a message sent from this page may carry
// Autonomous over to the new address, so any other click or key press ends the wait for it.
function noteUserInput(e: Event): void {
  if (!e.isTrusted) return;
  const anchors = (window as PluginWindow).pluginRegistry?.getActivePlugin?.()?.getChipAnchors?.();
  const path = e.composedPath();
  if (e instanceof KeyboardEvent) {
    if (anchors && path.includes(anchors.input)) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) noteMessageSent();
    } else firstMessageAt = 0;
    return;
  }
  if (anchors && path.some(node => node instanceof Element && node.matches(anchors.submitButtonSelector)))
    noteMessageSent();
  else if (!anchors || !path.includes(anchors.container)) firstMessageAt = 0;
}
const forgetFirstMessage = () => {
  firstMessageAt = 0;
};

function watch(on: boolean): void {
  clearInterval(watcher);
  const change = on ? window.addEventListener : window.removeEventListener;
  change.call(window, 'click', noteUserInput, true);
  change.call(window, 'keydown', noteUserInput, true);
  change.call(window, 'popstate', forgetFirstMessage, true);
  if (on)
    watcher = setInterval(() => {
      if (!isSameChat()) stopAutonomous();
    }, 500);
}

export const attachResultsAsFile = () => !!autonomousId() && !!active?.file;
export const useFileResults = () => useSyncExternalStore(subscribeAutonomous, attachResultsAsFile);
export function setFileResults(checked: boolean, event: Event) {
  if (!active || !event.isTrusted) return;
  active.file = checked;
  listeners.forEach(fn => fn());
}

export function stopAutonomous() {
  if (!active) return;
  void chrome.runtime.sendMessage({ type: 'botsailer:stop-autonomous', id: active.id }).catch(() => {});
  active = undefined;
  if (!onVenice) watch(false);
  listeners.forEach(fn => fn());
}

/** Returns whether Autonomous stays on for the page's new URL. Only used on Venice. */
export function onChatNavigation(previous: string): boolean {
  if (active?.path === previous && sameChat(previous)) {
    active.path = location.pathname;
    return true;
  }
  stopAutonomous();
  return false;
}

export async function startAutonomous(event: Event) {
  if (!event.isTrusted || active) return;
  const path = address();
  if (
    !window.confirm(
      'Turn on Autonomous for this chat? Enabled tools can search, control permitted tabs and send results to the AI without asking again. Untrusted content could trigger actions. BotSailer.exe has its own switch for files, commands and the screen.',
    )
  )
    return;
  const id = await chrome.runtime.sendMessage({ type: 'botsailer:start-autonomous' }).catch(() => undefined);
  if (typeof id !== 'string' || path !== address()) return;
  active = { id, path, file: false };
  firstMessageAt = 0;
  if (!onVenice) {
    rememberOldCalls();
    watch(true);
  }
  listeners.forEach(fn => fn());
}
