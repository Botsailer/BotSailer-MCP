// Venice starts call IDs at 1 again in later turns. Keep rerender protection within a turn.
const turns = '[data-chat-turn-anchor], .chat-messages-content [data-message-content]';
const onVenice = location.hostname === 'venice.ai';
const initialExamples = new WeakSet<Element>(onVenice ? document.querySelectorAll('pre') : []);

export function veniceTurn(node: Element) {
  return node.closest(turns);
}

export function lastTurn(): Element | undefined {
  const conversation = document.querySelectorAll(turns);
  return conversation[conversation.length - 1];
}

export function isCurrentTurn(node: Element): boolean {
  if (!onVenice) return true;
  const turn = veniceTurn(node);
  return !!turn && turn === lastTurn() && !initialExamples.has(node);
}

// Every new chat starts at one of these URLs and gets its own when the first message is sent.
const NEW_CHAT = /^\/chat\/(agent|text)\/?$/;
export const isNewChat = () => onVenice && NEW_CHAT.test(location.pathname);

/** Whether the page still shows the chat that was at this path, including a new chat that just got its URL. */
export const sameChat = (path: string) =>
  location.pathname === path || (NEW_CHAT.test(path) && location.pathname.startsWith(path.replace(/\/$/, '') + '/'));

export function scopeSignature(signature: string, node: Element): string {
  if (!onVenice) return signature;
  const turn = veniceTurn(node);
  const index = Array.from(document.querySelectorAll(turns)).findIndex(item => item === turn);
  return signature + ':turn-' + index;
}
