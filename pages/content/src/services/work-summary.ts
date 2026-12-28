import { autonomousId } from '../core/autonomous';
import { sameChat } from '../core/venice-turn';

/** One file change made by a tool, as reported by the desktop helper. */
export interface FileChange {
  action: 'edited' | 'created' | 'deleted' | 'moved';
  path: string;
  added: number;
  removed: number;
  recovery_id: string;
}

interface Running {
  name: string;
  since: number;
  stop: () => void;
}

const FILES = 'botsailer.app/files';
const STYLES = `
  .bar { font: 12px/1.4 system-ui, sans-serif; color: inherit; margin: 4px 0; padding: 4px 8px;
    border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: 8px; }
  .row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .text { flex: 1; min-width: 0; text-align: left; }
  button { font: inherit; color: inherit; background: none; cursor: pointer; border-radius: 6px; padding: 2px 8px;
    border: 1px solid color-mix(in srgb, currentColor 25%, transparent); }
  button:hover:enabled { background: color-mix(in srgb, currentColor 10%, transparent); }
  button:disabled { opacity: 0.5; cursor: default; }
  button.text { border-color: transparent; padding: 2px 0; }
  .add { color: #2da44e; } .del { color: #e5534b; }
  ul { list-style: none; margin: 4px 0 0; padding: 0; max-height: 180px; overflow: auto; }
  li { display: flex; gap: 8px; padding: 2px 0; }
  .path { flex: 1; min-width: 0; overflow-wrap: anywhere; font-family: ui-monospace, monospace; }
`;

let path = location.pathname;
let calls = 0;
let failed = 0;
let changes: FileChange[] = [];
let running: Running[] = [];
let undoneSinceLastResult: string[] = [];
let problem = '';
let delivery: { text: string; send?: () => void } | undefined;
let open = false;
let confirming = false;
let undoing = false;
let host: HTMLElement | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
const undone = new Set<string>();
const listeners = new Map<Element, () => void>();

const pending = () => changes.filter(c => !undone.has(c.recovery_id));
export const isUndone = (change: FileChange) => undone.has(change.recovery_id);

export const changesIn = (result: any): FileChange[] => {
  const found = result?._meta?.[FILES]?.changes;
  return Array.isArray(found)
    ? found.filter(c => typeof c?.recovery_id === 'string' && typeof c.path === 'string')
    : [];
};

/** Run `update` when something is undone, for as long as the element is on the page. */
export function onUndo(element: Element, update: () => void): void {
  listeners.set(element, update);
}

export function recordResult(ok: boolean, result: any): void {
  resetIfNewChat();
  calls++;
  if (!ok) failed++;
  changes.push(...changesIn(result));
  recordUndone(result);
  refresh();
}

/** Show a running call with a Stop button. Returns a function to call when it ends. */
export function trackRunning(name: string, stop: () => void): () => void {
  resetIfNewChat();
  const entry = { name, since: Date.now(), stop };
  running.push(entry);
  refresh();
  return () => {
    running = running.filter(r => r !== entry);
    refresh();
  };
}

/** Say why results have not been sent yet, with a button to send them now. */
export function showDelivery(text?: string, send?: () => void): void {
  if (delivery?.text === text) return;
  delivery = text ? { text, send } : undefined;
  refresh();
}

/** Tells the AI once about changes the user took back, so it does not rely on them. */
export function takeUndoNote(): string {
  if (!undoneSinceLastResult.length) return '';
  const files = [...new Set(undoneSinceLastResult)].join(', ');
  undoneSinceLastResult = [];
  return `[The user undid your changes to: ${files}. Read these files again before editing them.]\n`;
}

function recordUndone(result: any): FileChange[] {
  const ids = result?._meta?.[FILES]?.undone;
  if (!Array.isArray(ids)) return [];
  ids.forEach(id => undone.add(id));
  for (const [element, update] of listeners) {
    if (element.isConnected) update();
    else listeners.delete(element);
  }
  return changes.filter(c => ids.includes(c.recovery_id));
}

/** Undo changes, newest first. Returns why something was kept, or an empty string. */
export async function undoChanges(selected: FileChange[]): Promise<string> {
  if (undoing) return 'Another undo is running.';
  undoing = true;
  problem = '';
  refresh();
  const problems: string[] = [];
  try {
    let left = selected.filter(c => !undone.has(c.recovery_id)).reverse();
    while (left.length) {
      const result = await window.mcpClient.callTool(
        'undo_changes',
        { recovery_ids: left.slice(0, 100).map(c => c.recovery_id) },
        { userApproved: true, automation: autonomousId() },
      );
      undoneSinceLastResult.push(...recordUndone(result).map(c => c.path));
      const text: string = result?.content?.[0]?.text ?? '';
      const before = left.length;
      left = left.filter(c => !undone.has(c.recovery_id));
      if (!left.length || (!result?.isError && !text.includes('Stopped: ') && left.length < before)) continue;
      problems.push(text.split('Stopped: ').at(-1) || 'Could not undo.');
      // A file that changed since stays as it is. The others can still be undone.
      if (!/changed since|no longer exists|exists again/.test(text)) break;
      const kept = left[0].path;
      left = left.filter(c => c.path !== kept);
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  } finally {
    undoing = false;
    problem = problems.join(' ');
    refresh();
  }
  return problem;
}

function resetIfNewChat(): void {
  if (path === location.pathname) return;
  if (!sameChat(path)) {
    calls = failed = 0;
    changes = [];
    undoneSinceLastResult = [];
    problem = '';
    open = false;
  }
  path = location.pathname;
}

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
};
const button = (text: string, action: () => void, className = '') => {
  const el = element('button', className, text);
  el.type = 'button';
  el.onclick = e => {
    e.stopPropagation();
    if (e.isTrusted) action();
  };
  return el;
};
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "+3 −1" in green and red. */
export function lineCounts(list: FileChange[]): HTMLElement {
  const el = element('span');
  const sum = (key: 'added' | 'removed') => list.reduce((total, c) => total + (Number(c[key]) || 0), 0);
  const added = element('span', 'add', `+${sum('added')}`);
  const removed = element('span', 'del', `−${sum('removed')}`);
  added.style.color = '#2da44e';
  removed.style.color = '#e5534b';
  el.append(added, ' ', removed);
  return el;
}

function render(bar: HTMLElement): void {
  const current = pending();
  const files = Map.groupBy(current, c => c.path);
  const row = element('div', 'row');

  const text = button(
    '',
    () => {
      open = !open;
      refresh();
    },
    'text',
  );
  text.setAttribute('aria-expanded', String(open));
  const parts = [plural(calls, 'tool call')];
  if (failed) parts.push(`${failed} failed`);
  if (files.size) text.append(`${plural(files.size, 'file')} changed `, lineCounts(current), ' · ');
  text.append(parts.join(' · '));
  row.append(text);

  const call = running.at(-1);
  if (call) row.append(element('span', '', `Running ${call.name}…`), button('Stop', call.stop, 'stop'));
  if (current.length) {
    const last = button('Undo last', () => void undoChanges(current.slice(-1)), 'undo-last');
    const all = button(
      confirming ? `Revert ${plural(files.size, 'file')}?` : 'Revert all',
      () => {
        if (confirming) {
          confirming = false;
          void undoChanges(current);
          return;
        }
        confirming = true;
        refresh();
        setTimeout(() => {
          confirming = false;
          refresh();
        }, 4000);
      },
      'revert-all',
    );
    last.disabled = all.disabled = undoing;
    row.append(last, all);
  }
  bar.replaceChildren(row);
  if (delivery) {
    const waiting = element('div', 'row delivery');
    waiting.setAttribute('role', 'status');
    waiting.append(element('span', 'text', delivery.text));
    if (delivery.send) waiting.append(button('Send now', delivery.send, 'send-now'));
    bar.append(waiting);
  }
  if (problem) bar.append(element('div', 'del', problem));
  if (!open || !files.size) return;
  const list = element('ul');
  for (const [name, made] of files) {
    const item = element('li');
    item.append(element('span', '', made.at(-1)!.action), element('span', 'path', name), lineCounts(made));
    list.append(item);
  }
  bar.append(list);
}

const visible = () =>
  changes.length > 0 ||
  !!problem ||
  !!delivery ||
  (calls > 0 && !!autonomousId()) ||
  running.some(r => Date.now() - r.since > 1000); // quick calls must not make it flicker

function refresh(): void {
  resetIfNewChat();
  const container: HTMLElement | undefined = visible()
    ? window.pluginRegistry?.getActivePlugin?.()?.getChipAnchors?.()?.container
    : undefined;
  if (!container) host?.remove();
  else {
    if (!host) {
      host = document.createElement('div');
      host.id = 'botsailer-work-summary';
      const style = document.createElement('style');
      style.textContent = STYLES;
      host.attachShadow({ mode: 'open' }).append(style, element('div', 'bar'));
    }
    if (host.parentElement !== container) container.prepend(host);
    render(host.shadowRoot!.querySelector<HTMLElement>('.bar')!);
  }
  // The site can rebuild its composer or show another chat at any time.
  if (visible() || running.length) timer ??= setInterval(check, 1000);
  else {
    clearInterval(timer);
    timer = undefined;
  }
}

/** Redraw only when needed, so a click is never lost to a rebuilt button. */
function check(): void {
  const shown = !!host?.isConnected;
  if (path !== location.pathname || shown !== visible() || !shown) refresh();
}
