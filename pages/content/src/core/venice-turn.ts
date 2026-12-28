// Venice starts call IDs at 1 again in later turns. Keep rerender protection within a turn.
const turns = '[data-chat-turn-anchor], .chat-messages-content [data-message-content]';
const onVenice = location.hostname === 'venice.ai';
const initialExamples = new WeakSet<Element>(onVenice ? document.querySelectorAll('pre') : []);

/** The turn holding this node. A turn can hold smaller parts that match too, so take the outermost. */
export function veniceTurn(node: Element): Element | null {
  let turn = node.closest(turns);
  for (let outer = turn; outer; outer = outer.parentElement?.closest(turns) ?? null) turn = outer;
  return turn;
}

// Venice can add an empty placeholder after the last reply. It does not mean the chat moved on.
const turnList = (): Element[] =>
  Array.from(document.querySelectorAll(turns)).filter(
    el => !el.parentElement?.closest(turns) && (!!el.textContent?.trim() || !!el.querySelector('img,video,pre')),
  );

export const lastTurn = (): Element | undefined => turnList().at(-1);

export function isCurrentTurn(node: Element): boolean {
  if (!onVenice) return true;
  const turn = veniceTurn(node);
  return !!turn && turn === lastTurn() && !initialExamples.has(node);
}

/** Where a call was made. Venice can rebuild a finished reply, so the element alone is not enough. */
export interface CallPlace {
  turn: Element;
  index: number;
  text: string;
}
const places = new WeakMap<Element, CallPlace>();
const sourceText = (panel: Element) =>
  panel.closest<HTMLElement>('.function-block')?._mcpSource?.textContent?.trim() ?? '';

/** Note where a call is before it runs. Its card may be gone by the time the result arrives. */
export function rememberPlace(panel: Element): CallPlace | undefined {
  const turn = onVenice ? veniceTurn(panel) : null;
  if (!turn) return places.get(panel);
  const place = { turn, index: turnList().indexOf(turn), text: sourceText(panel) };
  places.set(panel, place);
  return place;
}

export const placeOf = (panel: Element) => places.get(panel) ?? rememberPlace(panel);

/** The turn as it is on the page now, 'gone' while it is being rebuilt, or 'over' once the chat moved on. */
export function findTurn(place: CallPlace): Element | 'gone' | 'over' {
  const list = turnList();
  const { turn } = place;
  if (turn.isConnected)
    return list.some(t => t !== turn && turn.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)
      ? 'over'
      : turn;
  if (list.length - 1 > place.index) return 'over';
  const last = list.at(-1);
  if (
    !last ||
    list.length - 1 !== place.index ||
    !place.text ||
    !Array.from(last.querySelectorAll('pre,code')).some(el => el.textContent?.trim() === place.text)
  )
    return 'gone';
  place.turn = last;
  return last;
}

// Every new chat starts at one of these URLs and gets its own when the first message is sent.
const NEW_CHAT = /^\/chat\/(agent|classic|text)\/?$/;
export const isNewChat = () => onVenice && NEW_CHAT.test(location.pathname);

/** Whether the page still shows the chat that was at this path, including a new chat that just got its URL. */
export const sameChat = (path: string) => {
  if (location.pathname === path) return true;
  const kind = NEW_CHAT.exec(path)?.[1];
  // Classic has two addresses, and either can be the start of its chat URLs.
  return !!kind && (kind === 'agent' ? /^\/chat\/agent\/./ : /^\/chat\/(classic|text)\/./).test(location.pathname);
};

export function scopeSignature(signature: string, node: Element): string {
  if (!onVenice) return signature;
  const turn = veniceTurn(node);
  const index = turn ? turnList().indexOf(turn) : -1;
  return signature + ':turn-' + index;
}
