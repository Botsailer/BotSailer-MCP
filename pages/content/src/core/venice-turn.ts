// Venice starts call IDs at 1 again in later turns. Keep rerender protection within a turn.
const turns = '[data-chat-turn-anchor], .chat-messages-content [data-message-content]';
const onVenice = location.hostname === 'venice.ai';
const initialExamples = new WeakSet<Element>(onVenice ? document.querySelectorAll('pre') : []);

export function veniceTurn(node: Element) {
  return node.closest(turns);
}

export function isCurrentTurn(node: Element): boolean {
  if (!onVenice) return true;
  const turn = veniceTurn(node);
  const conversation = document.querySelectorAll(turns);
  return !!turn && turn === conversation[conversation.length - 1] && !initialExamples.has(node);
}

export function scopeSignature(signature: string, node: Element): string {
  if (!onVenice) return signature;
  const turn = veniceTurn(node);
  const index = Array.from(document.querySelectorAll(turns)).findIndex(item => item === turn);
  return signature + ':turn-' + index;
}
