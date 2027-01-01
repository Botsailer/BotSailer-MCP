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

/**
 * Agent chats keep only the latest turn in one element, which they use again for every turn, and put the earlier
 * messages before it. The user's message inside it is new in each turn, and the messages before it count up.
 */
export const turnMark = (turn: Element | null | undefined): Element | undefined =>
  (turn?.hasAttribute('data-chat-turn-anchor') && turn.firstElementChild?.firstElementChild) || turn || undefined;

const turnIndex = (turn: Element): number =>
  turn.hasAttribute('data-chat-turn-anchor') && turn.parentElement
    ? Array.from(turn.parentElement.children).indexOf(turn)
    : turnList().indexOf(turn);

/** Whether the AI's reply is over and holds nothing but its thoughts, so nobody would go on from here. */
export function endedWithoutAnswer(turn: Element): boolean {
  const reply = Array.from(turn.querySelectorAll('.assistant')).at(-1);
  const content = reply?.querySelector('.assistant-content');
  // Still thinking, or stopped. A stopped reply has a third part that says so.
  if (!reply || !content || reply.querySelector('[data-testid^="agentic-"]') || reply.children.length > 2) return false;
  if (content.querySelector('pre, code, .function-block, img, video, [role="alert"]')) return false;
  // Ignore the collapsible thought transcript, including when expanded. Keep direct text nodes.
  const text = Array.from(content.childNodes)
    .filter(part => !(part as Element).firstElementChild?.matches('button[aria-expanded]'))
    .map(part => part.textContent)
    .join(' ')
    .trim()
    .replace(/\s+/g, ' ');
  if (!text) return true;
  // Some models put just the screenshot plan in the final reply.
  return /^(?:let me|i(?:['\u2019]ll| will)) (?:view|inspect|check|look at|open|review) (?:the |this |that )?(?:current |latest |new |captured )?(?:screenshot|screen capture|image)(?: now)?[.!\u2026]*$/i.test(
    text,
  );
}

export function isCurrentTurn(node: Element): boolean {
  if (!onVenice) return true;
  const turn = veniceTurn(node);
  return !!turn && turn === lastTurn() && !initialExamples.has(node);
}

/** Whether node belongs to a later reply than this earlier turn. False when that cannot be told for certain. */
export function isLaterTurn(earlier: Element | null, node: Element): boolean {
  const turn = onVenice ? veniceTurn(node) : null;
  return (
    !!turn &&
    !!earlier?.isConnected &&
    turn !== earlier &&
    !!(earlier.compareDocumentPosition(turn) & Node.DOCUMENT_POSITION_FOLLOWING)
  );
}

/** Where a call was made. Venice can rebuild a finished reply, so the element alone is not enough. */
export interface CallPlace {
  turn: Element;
  mark?: Element;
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
  const place = { turn, mark: turnMark(turn), index: turnIndex(turn), text: sourceText(panel) };
  places.set(panel, place);
  return place;
}

export const placeOf = (panel: Element) => places.get(panel) ?? rememberPlace(panel);

/** The turn as it is on the page now, 'gone' while it is being rebuilt, or 'over' once the chat moved on. */
export function findTurn(place: CallPlace): Element | 'gone' | 'over' {
  const list = turnList();
  const { turn } = place;
  if (turn.isConnected) {
    if (list.some(t => t !== turn && turn.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)) return 'over';
    // Loading older messages also moves the index, but leaves the user's message as it is.
    return turnIndex(turn) > place.index && turnMark(turn) !== place.mark ? 'over' : turn;
  }
  const last = list.at(-1);
  const index = last ? turnIndex(last) : -1;
  if (index > place.index) return 'over';
  if (
    !last ||
    index !== place.index ||
    !place.text ||
    !Array.from(last.querySelectorAll('pre,code')).some(el => el.textContent?.trim() === place.text)
  )
    return 'gone';
  place.turn = last;
  place.mark = turnMark(last);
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
  const index = turn ? turnIndex(turn) : -1;
  return signature + ':turn-' + index;
}
