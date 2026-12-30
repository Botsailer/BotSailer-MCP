/**
 * Which tool calls are new since Autonomous was turned on. Chat sites rebuild old replies while scrolling and
 * load earlier ones later, so a call that shows up now can still be an old one that must not run by itself.
 * Venice marks its turns, so it has exact rules of its own in venice-turn.ts.
 */
const onVenice = location.hostname === 'venice.ai';
const CALLS = 'pre, code, .function-block';
// Each delivered result and the instructions show up as a message from the user, on every site.
const AFTER_REPLY = '.function-result-container, .system-message-container';

const textOf = (node: Element) => (node.textContent ?? '').replace(/\s+/g, '');
const isCall = (text: string) => text.includes('function_call_start') || text.includes('<invoke');
let oldTexts = new Set<string>();
let oldNodes: Element[] = [];

/** Everything on the page now counts as old. */
export function rememberOldCalls(): void {
  oldNodes = Array.from(document.querySelectorAll(CALLS)).filter(node => isCall(textOf(node)));
  oldTexts = new Set(oldNodes.map(textOf));
}

/** Where a node is on the page. The source of a rendered call is hidden, so ask the closest visible parent. */
function topOf(node: Element): number | undefined {
  for (let el: Element | null = node; el && el !== document.body; el = el.parentElement) {
    const box = el.getBoundingClientRect();
    if (box.width || box.height) return box.top;
  }
  return undefined;
}

/** Position on the page, not in the document: some sites list the newest message first and flip it with CSS. */
export function isFreshCall(node: Element, userMessages: string): boolean {
  if (onVenice) return true;
  if (oldTexts.has(textOf(node))) return false;
  const top = topOf(node);
  if (top === undefined) return false;
  const isBelow = (other: Element) => {
    const box = other.getBoundingClientRect();
    return (box.width > 0 || box.height > 0) && !other.contains(node) && box.top > top;
  };
  oldNodes = oldNodes.filter(old => old.isConnected);
  return (
    !Array.from(document.querySelectorAll(userMessages + ', ' + AFTER_REPLY)).some(isBelow) &&
    !oldNodes.some(old => !node.contains(old) && isBelow(old.closest('.function-block') ?? old))
  );
}
