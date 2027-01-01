import {
  attachResultsAsFile,
  autonomousId,
  onChatNavigation,
  stopAutonomous,
  subscribeAutonomous,
} from '../../core/autonomous';
import { plural, showDelivery } from '../../services/work-summary';
import { pause, pollPause } from '../../core/pause';
import {
  endedWithoutAnswer,
  findTurn,
  isCurrentTurn,
  lastTurn,
  placeOf,
  sameChat,
  turnMark,
  type CallPlace,
} from '../../core/venice-turn';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { platformForUrl } from '@extension/storage';
import { BaseAdapterPlugin } from './base-adapter';
import type { AdapterCapability, AdapterPlugin, ChipAnchors } from '../plugin-types';
import { inputChips } from '../../services/input-chips';
import { NO_IMAGE_NOTE, withNote } from '../../services/result-images';
import { useUIStore } from '../../stores/ui.store';
import { failUnfinishedCall } from '../../render_prescript/src/renderer/components';
import { MCPPopover } from '../../components/mcpPopover/mcpPopover';

const PROMPT = 'form textarea[name="prompt-textarea"]:not([aria-hidden="true"])';
const SEND =
  'button:is([aria-label="Submit chat" i],[aria-label="Send message" i],[aria-label="Send" i],[data-testid="minds-chat-send-button"]):not([aria-label*="stop" i],[aria-label*="voice" i],[aria-label*="record" i])';
const STOP = 'button:is([aria-label*="stop" i],[data-testid*="stop" i])';
const ATTACHED = 'button[data-testid^="minds-chat-remove-attachment"]';
const USER_MESSAGE = '[data-testid="user-message"],[role="group"]';
const generating = (form: HTMLFormElement) =>
  Array.from(form.querySelectorAll(STOP)).some(el => el.getClientRects().length);

// MCPPopover already writes changes to the UI store. No second, legacy state to synchronize.
const toggles = {
  getState() {
    const { mcpEnabled, preferences } = useUIStore.getState();
    const { autoInsert, autoSubmit, autoExecute } = preferences;
    return { mcpEnabled, autoInsert, autoSubmit, autoExecute };
  },
  setMCPEnabled() {},
  setAutoInsert() {},
  setAutoSubmit() {},
  setAutoExecute() {},
  updateUI() {},
};

/** The results of one reply, kept until Venice has taken them or the chat has moved on. */
interface Delivery {
  automation?: string;
  place: CallPlace;
  path: string;
  items: Map<Element, string>;
  images: Map<Element, File>;
  /** BotSailer's own files in the upload field. */
  files: File[];
  /** Venice did not take a picture, for example because the model cannot see. */
  noImage?: boolean;
  changed: number;
  /** When something other than a running call or the AI's own answer started holding this up. */
  idle: number;
  /** The reply's length when it last grew, and when that was. */
  grew: { length: number; at: number };
  gone: number;
  /** The results as they were put into the message box, and when. */
  queued?: { results: string[]; at: number };
  /** Set when the results themselves went into a file. The note is the message that goes with it. */
  attachment?: { note: string };
  noFile?: boolean;
  /** What was already in the message box when another result arrived. It must be replaced, not sent. */
  outdated?: { text: string; files: File[] };
  failures: number;
  retryAt: number;
}

const lastMark = () => turnMark(lastTurn());

const MAX_REMINDERS = 2;
const GO_ON =
  '[BotSailer] Your last reply ended without an answer or a tool call. ' +
  'If you saved a screenshot, use view_media with its path to inspect it. If the task is unfinished, write the ' +
  'next tool call as a jsonl block in your reply itself, not only in your thinking. If it is finished, tell me the result.';

const expectedText = (results: string[]) => '---\n' + results.join('\n\n').replace(/\r\n?/g, '\n').trim();
const callKey = (panel: Element) =>
  ['data-call-id', 'data-function-name', 'data-call-signature'].map(name => panel.getAttribute(name)).join(' ');

type InsertOptions = Parameters<NonNullable<AdapterPlugin['insertText']>>[1];

export class VeniceAdapter extends BaseAdapterPlugin {
  static readonly hostnames = [/^venice\.ai$/];
  static readonly capabilities: AdapterCapability[] = [
    'text-insertion',
    'form-submission',
    'file-attachment',
    'dom-manipulation',
  ];
  readonly name = 'VeniceAdapter';
  readonly version = '1.0.0';
  readonly hostnames = VeniceAdapter.hostnames;
  readonly capabilities = VeniceAdapter.capabilities;

  private observer?: MutationObserver;
  private mount?: { host: HTMLElement; root: Root };
  private submitting = false;
  private path = '';
  private delivery?: Delivery;
  // Panels whose results were sent.
  private readonly delivered = new WeakSet<Element>();
  // Files in the upload field when the user or BotSailer pressed Send, with the last turn at that time.
  private readonly submittedFiles = new Map<File, Element | undefined>();
  private readonly pickedFiles = new WeakMap<File, number>();

  // The user's message whose reply was stopped in Venice itself, and how many calls in a row were cut off.
  private stoppedTurn?: Element;
  private cutOff = 0;
  private watching = false;

  /** A reply can end in the middle of a call. Without an answer its card would spin forever. */
  private async watchUnfinished(): Promise<void> {
    if (this.watching || !document.querySelector('.function-block.function-loading')) return;
    this.watching = true;
    let text: string | null | undefined;
    let since = Date.now();
    try {
      while (this.observer) {
        const turn = lastTurn();
        const cards = turn?.querySelectorAll<HTMLElement>('.function-block.function-loading') ?? [];
        if (!turn || !cards.length) return;
        const form = this.findPromptTextarea()?.form;
        if (turn.textContent !== text || !form || generating(form)) {
          text = turn.textContent;
          since = Date.now();
        } else if (Date.now() - since > 8000) {
          this.cutOff++;
          // Do not restart a reply the user stopped, or repeat a call that never gets through.
          const report = turnMark(turn) !== this.stoppedTurn && this.cutOff <= 3;
          for (const card of cards)
            failUnfinishedCall(card, report && isCurrentTurn(card._mcpSource ?? card) && !card.closest(USER_MESSAGE));
          return;
        }
        await pollPause(1000);
      }
    } finally {
      this.watching = false;
    }
  }

  private reminders = 0;
  private unsubscribeAutonomous?: () => void;
  private replyGrant?: string;

  /**
   * An AI can end its reply after only thinking about the next step. In Autonomous nobody is there to notice, so
   * ask it to go on, but not forever.
   */
  private async watchEmptyReplies(): Promise<void> {
    const grant = autonomousId();
    if (!grant || this.replyGrant === grant) return;
    this.replyGrant = grant;
    this.reminders = 0;
    // The reply that was there when Autonomous was turned on is the user's business.
    let handled = lastMark();
    let candidate: Element | undefined;
    let previousText: string | null = null;
    let since = 0;
    let told = false;
    try {
      while (this.observer && autonomousId() === grant) {
        await pollPause(1000);
        if (!this.observer || autonomousId() !== grant) return;
        const turn = lastTurn();
        const mark = turnMark(turn);
        const input = this.findPromptTextarea();
        if (
          !turn ||
          !input?.form ||
          mark === handled ||
          mark === this.stoppedTurn ||
          this.delivery ||
          generating(input.form) ||
          !useUIStore.getState().mcpEnabled ||
          !endedWithoutAnswer(turn)
        ) {
          since = 0;
          if (told) showDelivery();
          told = false;
          continue;
        }
        if (!since || candidate !== mark || previousText !== turn.textContent) {
          candidate = mark;
          previousText = turn.textContent;
          since = Date.now();
        }
        if (Date.now() - since < 3000) continue;
        if (this.reminders >= MAX_REMINDERS) {
          showDelivery('The AI keeps ending its reply without an answer. Send a message to go on.');
          told = true;
          continue;
        }
        // Never mix with what the user is writing.
        if (input.value || inputChips.hasPending() || this.holdsFile(input.form, [])) continue;
        if (!mark || this.submitting) continue;
        const stillWaiting = () => {
          const current = lastTurn();
          return (
            autonomousId() === grant &&
            !!current &&
            turnMark(current) === mark &&
            mark !== this.stoppedTurn &&
            !this.delivery &&
            this.canSendResults(input) &&
            !inputChips.hasPending() &&
            input.value === GO_ON &&
            endedWithoutAnswer(current)
          );
        };
        if (!(await this.insertText(GO_ON, { raw: true, targetElement: input }))) continue;
        since = 0;
        if (await this.submitForm({ formElement: input.form }, undefined, stillWaiting)) {
          handled = mark;
          this.reminders++;
        } else this.clearOutdated(input, { text: GO_ON, files: [] });
      }
    } finally {
      if (this.replyGrant === grant) {
        if (told) showDelivery();
        this.replyGrant = undefined;
      }
    }
  }

  private endDelivery(): void {
    this.delivery = undefined;
    showDelivery();
  }

  // Group a complete assistant turn, including slow or approval-gated calls.
  queueToolResult(panel: Element, result: string, images: File[] = []): void {
    if (!panel.classList.contains('unfinished')) this.cutOff = 0;
    this.reminders = 0;
    const place = placeOf(panel);
    const { mcpEnabled, preferences } = useUIStore.getState();
    const automation = autonomousId();
    if (!place || !mcpEnabled || (!automation && !preferences.autoInsert)) return;
    const turn = findTurn(place);
    if (turn === 'over') return;
    let current = this.delivery;
    if (!current || current.automation !== automation || findTurn(current.place) !== turn) {
      current = {
        automation,
        place,
        path: location.pathname,
        items: new Map(),
        images: new Map(),
        files: [],
        changed: 0,
        idle: 0,
        grew: { length: -1, at: 0 },
        gone: 0,
        failures: 0,
        retryAt: 0,
      };
    }
    // The same call run again from a rebuilt card replaces its earlier result.
    for (const old of current.items.keys())
      if (old !== panel && !old.isConnected && callKey(old) === callKey(panel)) {
        current.items.delete(old);
        current.images.delete(old);
      }
    current.items.set(panel, result);
    // One picture per message. The newest shows how things are now.
    if (images.length) current.images.set(panel, images.at(-1)!);
    current.changed = Date.now();
    current.idle = current.failures = current.retryAt = 0;
    this.unqueue(current);
    if (this.delivery === current) return;
    this.delivery = current;
    void this.deliver(current);
  }

  /** Start over with putting the results into the message box. */
  private unqueue(d: Delivery): void {
    if (d.queued) {
      inputChips.dropResults(d.queued.results);
      d.outdated = { text: d.attachment?.note ?? expectedText(d.queued.results), files: d.files };
    }
    d.queued = d.attachment = undefined;
    d.files = [];
  }

  /** Keep trying until the results are sent. One missed step must never end the loop. */
  private async deliver(d: Delivery): Promise<void> {
    let since = Date.now();
    let reason: string | undefined;
    while (this.delivery === d) {
      let next: string | boolean;
      try {
        next = await this.deliveryStep(d);
      } catch (error) {
        console.error('[BotSailer] Sending the tool results failed. Trying again.', error);
        next = 'Sending did not work. Trying again…';
      }
      if (this.delivery !== d) return;
      if (next === true) return this.endDelivery();
      const text = next || undefined;
      if (text !== reason) {
        reason = text;
        since = Date.now();
      }
      // A normal short wait needs no message.
      showDelivery(reason && Date.now() - since > 1500 ? reason : undefined, () => void this.sendNow(d));
      await pollPause(250);
    }
  }

  /** One step. Returns true when finished, otherwise why it is waiting, or false for a normal wait. */
  private async deliveryStep(d: Delivery): Promise<string | boolean> {
    const { mcpEnabled, preferences } = useUIStore.getState();
    const { automation } = d;
    if (
      !mcpEnabled ||
      automation !== autonomousId() ||
      (!automation && !preferences.autoInsert) ||
      !sameChat(d.path) ||
      // Autonomous waits as long as this turn lasts. A long answer must not end the loop.
      (!automation && Date.now() - d.changed > 90000)
    )
      return true;
    const turn = findTurn(d.place);
    if (turn === 'over') return true;
    if (turn === 'gone') {
      d.gone ||= Date.now();
      return Date.now() - d.gone > 30000;
    }
    d.gone = 0;
    if (Date.now() - d.changed < 300 + preferences.autoInsertDelay * 1000) return false;
    const input = this.findPromptTextarea();
    if (!input?.form) return 'Waiting for the message box…';

    if (d.outdated) {
      this.clearOutdated(input, d.outdated);
      d.outdated = undefined;
    }

    if (!d.queued) {
      // An empty Venice prompt can show Voice instead of Send.
      // Only what the AI writes counts. A result that arrives in BotSailer's own card must not start the wait again.
      let length = turn.textContent?.length ?? 0;
      for (const card of turn.querySelectorAll('.function-block'))
        if (!card.parentElement?.closest('.function-block')) length -= card.textContent?.length ?? 0;
      if (length !== d.grew.length || generating(input.form)) d.grew = { length, at: Date.now() };
      if (generating(input.form)) {
        d.idle = 0;
        return 'Waiting for the AI to finish its reply…';
      }
      if (turn.querySelector('.exec-running') || (window as any).__mcpExecPending) {
        d.idle = 0;
        return false;
      }
      const answered = new Set(Array.from(d.items.keys(), callKey));
      const open = Array.from(turn.querySelectorAll('.function-loading, .function-results-panel[data-call-id]')).some(
        el =>
          !el.closest(USER_MESSAGE) &&
          (el.classList.contains('function-loading') ||
            !(d.items.has(el) || this.delivered.has(el) || answered.has(callKey(el)))),
      );
      // The last call can appear just after Venice stops answering. Wait until the reply has settled.
      if (Date.now() - d.grew.at < 1200) return false;
      if (open) {
        d.idle ||= Date.now();
        // Nobody presses Run in Autonomous, so a call that never starts must not hold back the others.
        if (!automation || Date.now() - d.idle < 12000) return 'Waiting for another call in this reply…';
      }
      return this.queueResults(d, input);
    }

    const { results, at } = d.queued;
    if (!automation && !preferences.autoSubmit) return true;
    if (Date.now() - at < preferences.autoSubmitDelay * 1000 || Date.now() < d.retryAt)
      return d.failures > 1 ? 'Venice did not take the result. Trying again…' : false;
    if (d.attachment && !attachResultsAsFile()) {
      d.attachment = undefined;
      if (input.value.trim()) return true;
      return this.queueResults(d, input);
    }
    const inserted = input.value.trim() === (d.attachment?.note ?? expectedText(results));
    if (!inserted) {
      if (!d.attachment && !inputChips.matchesResults(this, results)) {
        // Sent or removed by the user.
        if (!inputChips.holdsAny(results)) return true;
        return 'Waiting: send or remove the other attachment.';
      }
      if (input.value) return automation ? 'Waiting: send or clear your draft.' : true;
    }
    if (this.holdsFile(input.form, d.files)) return automation ? 'Waiting: send or remove your attached file.' : true;
    if (!this.canSendResults(input, d.files)) return automation ? 'Waiting for the AI to finish its reply…' : true;
    if (d.attachment && !inserted) await this.insertText(d.attachment.note, { raw: true, targetElement: input });
    if (
      await this.submitForm(
        { formElement: input.form },
        { delivery: d, results, place: d.place, automation, attachment: d.attachment, files: d.files },
      )
    ) {
      this.markDelivered(d);
      return true;
    }
    d.failures++;
    if (d.failures >= 2 && d.files.some(file => file.type.startsWith('image/'))) {
      // The upload may never finish. The text of the result matters more than the picture.
      d.noImage = true;
      this.unqueue(d);
      return false;
    }
    d.retryAt = Date.now() + Math.min(500 * 2 ** d.failures, 8000);
    return false;
  }

  /** Take BotSailer's own earlier text and file back out. Anything the user changed stays. */
  private clearOutdated(input: HTMLTextAreaElement, { text, files }: NonNullable<Delivery['outdated']>): void {
    if (input.value.trim() === text) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, '');
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    }
    if (!files.length || !input.form) return;
    for (const button of input.form.querySelectorAll<HTMLButtonElement>(ATTACHED))
      if (!this.isForeign(button.getAttribute('aria-label') ?? '', files)) button.click();
    for (const field of input.form.querySelectorAll<HTMLInputElement>('input[type=file]'))
      if (field.files?.[0] && files.includes(field.files[0])) field.files = new DataTransfer().files;
  }

  private markDelivered(d: Delivery): void {
    const answered = new Set(Array.from(d.items.keys(), callKey));
    d.items.forEach((_, panel) => this.delivered.add(panel));
    d.place.turn.querySelectorAll('.function-results-panel[data-call-id]').forEach(panel => {
      if (answered.has(callKey(panel))) this.delivered.add(panel);
    });
  }

  /** Put the results into the message box, as a file if the user chose that. */
  private async queueResults(d: Delivery, input: HTMLTextAreaElement): Promise<string | boolean> {
    const items = [...d.items];
    if (items.every(([panel]) => panel.isConnected))
      items.sort(([a], [b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const results = items.map(([, text]) => text);
    const image = items.map(([panel]) => d.images.get(panel)).findLast(file => file);
    if (image && !d.noImage && this.holdsFile(input.form!, []))
      return d.automation ? 'Waiting: send or remove your attached file.' : true;
    const picture = image && !d.noImage ? [image] : [];
    if (image && d.noImage) results.push(withNote(results.pop()!, NO_IMAGE_NOTE));
    if (attachResultsAsFile() && !d.noFile && !input.value && !inputChips.hasPending() && this.canSendResults(input)) {
      const file = new File([results.join('\n\n')], 'BotSailer-' + Date.now() + '.txt', { type: 'text/plain' });
      if (this.attachFiles([file, ...picture])) {
        d.files = [file, ...picture];
        d.attachment = {
          note: `Continue with the ${plural(results.length, 'tool result')} attached in ${file.name}.`,
        };
        d.queued = { results, at: Date.now() };
        return false;
      }
      d.noFile = true;
    }
    if (picture.length) {
      if (!this.attachFiles(picture)) {
        d.noImage = true;
        return false;
      }
      d.files = picture;
    }
    for (const text of results) {
      if (inputChips.tryCapture(this, text, { source: 'tool-result' })) continue;
      inputChips.dropResults(results);
      return 'Waiting for the message box…';
    }
    d.queued = { results, at: Date.now() };
    return false;
  }

  /** The user pressed Send now: send with whatever else is in the message box. */
  private async sendNow(d: Delivery): Promise<void> {
    const input = this.findPromptTextarea();
    if (this.delivery !== d || !input?.form || generating(input.form)) return;
    if (!d.queued) await this.queueResults(d, input);
    if (d.queued && (await this.submitForm({ formElement: input.form }))) {
      this.markDelivered(d);
      if (this.delivery === d) this.endDelivery();
    }
  }

  // Venice can leave a file in its upload field after sending it.
  private wasSent(file: File): boolean {
    return this.submittedFiles.has(file) && this.submittedFiles.get(file) !== lastMark();
  }

  // Runs before the site handles the click or key. The files count as sent once a new turn appears.
  private readonly noteSubmit = (e: Event): void => {
    const input = this.findPromptTextarea();
    if (!input?.form || !(e.target instanceof Element)) return;
    if (e.isTrusted && e.type === 'click' && input.form.contains(e.target.closest(STOP))) this.stoppedTurn = lastMark();
    const sends =
      e instanceof KeyboardEvent
        ? e.isTrusted && e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === input
        : input.form.contains(e.target.closest(SEND));
    if (!sends) return;
    for (const field of input.form.querySelectorAll<HTMLInputElement>('input[type=file]'))
      for (const file of field.files ?? []) if (!this.wasSent(file)) this.submittedFiles.set(file, lastMark());
  };

  private readonly notePicked = (e: Event): void => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'file')
      for (const file of e.target.files ?? []) this.pickedFiles.set(file, Date.now());
  };

  /** Whether an attachment button names a file other than these. A picture can be shown without its name. */
  private isForeign(label: string, own: File[]): boolean {
    return !own.some(file => label.includes(file.name)) && (!own.length || /\.\w{2,5}\b/.test(label));
  }

  /** Whether the message box holds a file that is not sent yet, other than BotSailer's own. */
  private holdsFile(form: HTMLFormElement, own: File[]): boolean {
    const shown = Array.from(form.querySelectorAll(ATTACHED), el => el.getAttribute('aria-label') ?? '');
    if (shown.length > own.length || shown.some(label => this.isForeign(label, own))) return true;
    const files = Array.from(form.querySelectorAll<HTMLInputElement>('input[type=file]')).flatMap(field =>
      Array.from(field.files ?? []),
    );
    return files.some(file => {
      if (own.includes(file) || this.wasSent(file)) return false;
      // Agent chats show every waiting file. One that is only left in the hidden field was sent or removed.
      if (!form.querySelector('[data-testid="minds-chat-attach-button"]')) return true;
      return Date.now() - (this.pickedFiles.get(file) ?? 0) < 5000 || !!form.textContent?.includes(file.name);
    });
  }

  private canSendResults(input: HTMLTextAreaElement, ownFiles: File[] = []): boolean {
    const { mcpEnabled, preferences } = useUIStore.getState();
    return (
      mcpEnabled &&
      (!!autonomousId() || (preferences.autoSubmit && preferences.autoInsert)) &&
      !!input.form &&
      !generating(input.form) &&
      !this.holdsFile(input.form, ownFiles)
    );
  }

  isSupported(): boolean {
    return platformForUrl(location.href)?.id === 'venice';
  }

  private findPromptTextarea(): HTMLTextAreaElement | undefined {
    if (!this.shouldHandleEvents()) return;
    // Both chats also render a hidden textarea to measure the draft.
    return Array.from(document.querySelectorAll<HTMLTextAreaElement>(PROMPT)).find(
      el => el.form && !el.disabled && !el.readOnly && el.getClientRects().length > 0,
    );
  }

  getChipAnchors(): ChipAnchors | null {
    const input = this.findPromptTextarea();
    if (!input?.form) return null;
    return { input, container: input.form, submitButtonSelector: `form:has(textarea[name="prompt-textarea"]) ${SEND}` };
  }

  async insertText(text: string, options?: InsertOptions): Promise<boolean> {
    const input = this.findPromptTextarea();
    if (!input || (options?.targetElement && options.targetElement !== input)) return false;
    if (inputChips.tryCapture(this, text, options)) return true;

    // Use the native setter so React's controlled textarea sees a change on input.
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setValue) return false;
    const separator = input.value && !text.startsWith('\n') ? '\n\n' : '';
    const value = (input.value + separator + text).replace(/\r\n?/g, '\n');
    setValue.call(input, value);
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return input.value === value;
  }

  async submitForm(
    options?: { formElement?: HTMLFormElement },
    automatic?: {
      delivery: Delivery;
      results: string[];
      place: CallPlace;
      automation?: string;
      attachment?: { note: string };
      files: File[];
    },
    reminderValid?: () => boolean,
  ): Promise<boolean> {
    const input = this.findPromptTextarea();
    const form = input?.form;
    if (!input || !form || this.submitting || (options?.formElement && options.formElement !== form)) return false;
    const path = location.pathname;
    this.submitting = true;
    try {
      if (!reminderValid) await inputChips.flushBeforeSubmit(this);
      const attachment = automatic?.attachment;
      const files = automatic?.files ?? [];
      if (files.length) await pause(400);
      const expected = reminderValid ? GO_ON : (attachment?.note ?? (automatic && expectedText(automatic.results)));
      // React mounts and enables Send asynchronously after receiving the prompt.
      const deadline = Date.now() + (automatic?.automation ? 20000 : files.length ? 15000 : 5000);
      do {
        if (
          (reminderValid && !reminderValid()) ||
          !sameChat(path) ||
          this.findPromptTextarea() !== input ||
          input.form !== form ||
          !input.value.trim() ||
          generating(form)
        )
          return false;
        if (
          automatic &&
          (this.delivery !== automatic.delivery ||
            !automatic.delivery.queued ||
            findTurn(automatic.place) !== automatic.place.turn ||
            autonomousId() !== automatic.automation ||
            inputChips.hasPending() ||
            (attachment && !attachResultsAsFile()) ||
            !this.canSendResults(input, files) ||
            input.value.trim() !== expected)
        )
          return false;
        const button = Array.from(form.querySelectorAll<HTMLButtonElement>(SEND)).find(
          el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length,
        );
        // Venice may clear the native input while showing an uploaded file chip.
        const attached =
          form.querySelectorAll(ATTACHED).length >= files.length ||
          files.every(
            file =>
              Array.from(form.querySelectorAll<HTMLInputElement>('input[type=file]')).some(field =>
                Array.from(field.files ?? []).includes(file),
              ) ||
              Array.from(form.querySelectorAll('*')).some(
                el => !el.contains(input) && el.textContent?.trim() === file.name,
              ),
          );
        // Agent chats show context usage as a permanent progressbar beside Send. Uploads appear outside that row.
        const row = button?.closest('[data-testid="minds-chat-input-actions"]') ?? button?.parentElement;
        const uploading = Array.from(form.querySelectorAll('[aria-busy="true"], [role="progressbar"]')).some(
          el => !row?.contains(el),
        );
        if (button && attached && !uploading) {
          const mark = lastMark();
          button.click();
          // Leave the cursor in the message box unless the user is somewhere else on the page.
          const focused = document.activeElement;
          if (automatic && (!focused || focused === document.body || form.contains(focused)))
            input.focus({ preventScroll: true });
          // Venice empties the box or starts answering at once. If it did neither, the click was lost.
          if (!automatic && !reminderValid) return true;
          const clicked = Date.now();
          while (Date.now() - clicked < 5000) {
            if (input.value.trim() !== expected || !input.isConnected || generating(form) || lastMark() !== mark)
              return true;
            await pollPause(100);
          }
          return false;
        }
        await pollPause(100);
      } while (Date.now() < deadline);
      return false;
    } finally {
      this.submitting = false;
    }
  }

  async attachFile(file: File, options?: { inputElement?: HTMLInputElement }): Promise<boolean> {
    return this.attachFiles([file], options?.inputElement);
  }

  private attachFiles(files: File[], inputElement?: HTMLInputElement): boolean {
    const field = this.findPromptTextarea()?.form?.querySelector<HTMLInputElement>(
      'input[type="file"][name="attachments"], [data-testid="minds-chat-dropzone"] input[type="file"]',
    );
    if (!field || field.disabled || (inputElement && inputElement !== field)) return false;
    if (files.length > 1 && !field.multiple) return false;
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    field.files = transfer.files;
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  async activate(): Promise<void> {
    await super.activate();
    // Both the registry and the adapter store can activate the same instance.
    if (this.observer) return;
    this.path = location.pathname;
    this.observer = new MutationObserver(() => this.syncComposerPopover());
    this.observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('click', this.noteSubmit, true);
    document.addEventListener('keydown', this.noteSubmit, true);
    document.addEventListener('change', this.notePicked, true);
    this.unsubscribeAutonomous = subscribeAutonomous(() => void this.watchEmptyReplies());
    void this.watchEmptyReplies();
    this.syncComposerPopover();
  }

  private syncComposerPopover(): void {
    void this.watchUnfinished();
    if (this.path !== location.pathname) {
      const autonomous = onChatNavigation(this.path);
      // A new chat gets its URL after the first message. Keep results that are already on their way.
      if (!autonomous && !(this.delivery && sameChat(this.path))) {
        this.endDelivery();
        // Venice changes the URL while the first message goes out. Its file still counts as sent.
        if (!sameChat(this.path)) this.submittedFiles.clear();
        inputChips.teardown();
      }
      this.path = location.pathname;
    }
    if (this.mount?.host.isConnected && this.isSupported()) return;
    this.removeComposerPopover();
    const form = this.findPromptTextarea()?.form;
    if (!form) return;
    const actions = form.querySelector('[data-testid="minds-chat-input-actions"]');
    const send = form.querySelector(SEND) ?? form.querySelector('button[aria-label*="voice" i]');
    const row = actions ?? send?.parentElement ?? form;
    const host = document.createElement('div');
    host.dataset.veniceMcp = '';
    host.style.cssText = 'display:flex;align-items:center;flex-shrink:0;margin-inline:4px';
    row.insertBefore(host, actions ? actions.lastElementChild : send);
    const root = createRoot(host);
    this.mount = { host, root };
    root.render(createElement(MCPPopover, { toggleStateManager: toggles, adapterName: this.name }));
  }

  private removeComposerPopover(): void {
    this.mount?.root.unmount();
    this.mount?.host.remove();
    this.mount = undefined;
  }

  async deactivate(): Promise<void> {
    stopAutonomous();
    this.endDelivery();
    this.unsubscribeAutonomous?.();
    this.observer?.disconnect();
    this.observer = undefined;
    document.removeEventListener('click', this.noteSubmit, true);
    document.removeEventListener('keydown', this.noteSubmit, true);
    document.removeEventListener('change', this.notePicked, true);
    this.removeComposerPopover();
    inputChips.teardown();
    await super.deactivate();
  }

  async cleanup(): Promise<void> {
    if (this.observer) await this.deactivate();
    await super.cleanup();
  }
}
