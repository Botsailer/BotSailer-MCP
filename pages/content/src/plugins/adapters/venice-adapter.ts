import { attachResultsAsFile, autonomousId, onChatNavigation, stopAutonomous } from '../../core/autonomous';
import { isCurrentTurn, veniceTurn } from '../../core/venice-turn';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { platformForUrl } from '@extension/storage';
import { BaseAdapterPlugin } from './base-adapter';
import type { AdapterCapability, AdapterPlugin, ChipAnchors } from '../plugin-types';
import { inputChips } from '../../services/input-chips';
import { useUIStore } from '../../stores/ui.store';
import { MCPPopover } from '../../components/mcpPopover/mcpPopover';

const PROMPT = 'form textarea[name="prompt-textarea"]:not([aria-hidden="true"])';
const SEND =
  'button:is([aria-label="Submit chat" i],[aria-label="Send message" i],[aria-label="Send" i],[data-testid="minds-chat-send-button"]):not([aria-label*="stop" i],[aria-label*="voice" i],[aria-label*="record" i])';
const STOP = 'button:is([aria-label*="stop" i],[data-testid*="stop" i])';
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
  private batch?: {
    automation?: string;
    turn: Element;
    path: string;
    items: Map<Element, string>;
    timer: number;
    deadline: number;
  };

  private cancelBatch(): void {
    if (this.batch) window.clearTimeout(this.batch.timer);
    this.batch = undefined;
  }

  // Group a complete assistant turn, including slow or approval-gated calls.
  queueToolResult(panel: Element, result: string): void {
    const turn = veniceTurn(panel);
    const { mcpEnabled, preferences } = useUIStore.getState();
    const automation = autonomousId();
    if (!turn || !mcpEnabled || (!automation && !preferences.autoInsert) || !isCurrentTurn(panel)) return;
    if (this.batch?.turn !== turn || this.batch.automation !== automation) this.cancelBatch();
    const batch = (this.batch ??= {
      turn,
      automation,
      path: location.pathname,
      items: new Map<Element, string>(),
      timer: 0,
      deadline: 0,
    });
    window.clearTimeout(batch.timer);
    batch.items.set(panel, result);
    batch.deadline = Date.now() + 90000;
    const complete = async () => {
      if (batch !== this.batch) return;
      const current = useUIStore.getState();
      if (
        !current.mcpEnabled ||
        automation !== autonomousId() ||
        (!automation && !current.preferences.autoInsert) ||
        batch.path !== location.pathname ||
        !isCurrentTurn(turn) ||
        Date.now() > batch.deadline
      ) {
        this.cancelBatch();
        return;
      }
      const panels = Array.from(turn.querySelectorAll('.function-results-panel[data-call-id]'));
      const input = this.findPromptTextarea();
      const busy =
        !input ||
        !!turn.querySelector('.function-loading,.exec-running') ||
        !!(window as any).__mcpExecPending ||
        panels.some(p => !batch.items.has(p)) ||
        // An empty Venice prompt can show Voice instead of Send.
        !input.form ||
        generating(input.form);
      if (busy) {
        batch.timer = window.setTimeout(complete, 250);
        return;
      }
      if (!panels.length || panels.length !== batch.items.size) {
        this.cancelBatch();
        return;
      }
      const results = panels.map(p => batch.items.get(p)!);
      this.cancelBatch();
      if (attachResultsAsFile() && !input.value && !inputChips.hasPending() && this.canSendResults(input)) {
        const file = new File([results.join('\n\n')], 'BotSailer-' + Date.now() + '.txt', { type: 'text/plain' });
        if (await this.attachFile(file)) {
          if (
            this.findPromptTextarea() !== input ||
            input.value ||
            !isCurrentTurn(turn) ||
            autonomousId() !== automation ||
            !attachResultsAsFile() ||
            inputChips.hasPending()
          )
            return;
          const note = 'Continue with the tool results attached in ' + file.name + '.';
          if (await this.insertText(note, { raw: true, targetElement: input })) {
            await this.submitForm(
              { formElement: input.form! },
              { results, turn, automation, attachment: { file, note } },
            );
          }
          return;
        }
      }
      for (const text of results) {
        if (!inputChips.tryCapture(this, text, { source: 'tool-result' })) return;
      }
      if (!automation && !current.preferences.autoSubmit) return;
      const delay = current.preferences.autoSubmitDelay * 1000;
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (
        this.batch ||
        !isCurrentTurn(turn) ||
        batch.path !== location.pathname ||
        this.findPromptTextarea() !== input ||
        input.value ||
        automation !== autonomousId() ||
        !this.canSendResults(input) ||
        !inputChips.matchesResults(this, results)
      )
        return;
      await this.submitForm({ formElement: input.form! }, { results, turn, automation });
    };
    batch.timer = window.setTimeout(complete, 650 + preferences.autoInsertDelay * 1000);
  }

  private canSendResults(input: HTMLTextAreaElement, ownFile?: File): boolean {
    const { mcpEnabled, preferences } = useUIStore.getState();
    return (
      mcpEnabled &&
      (!!autonomousId() || (preferences.autoSubmit && preferences.autoInsert)) &&
      !!input.form &&
      !generating(input.form) &&
      !Array.from(input.form.querySelectorAll<HTMLInputElement>('input[type=file]')).some(field =>
        Array.from(field.files ?? []).some(file => file !== ownFile),
      )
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
    automatic?: { results: string[]; turn: Element; automation?: string; attachment?: { file: File; note: string } },
  ): Promise<boolean> {
    const input = this.findPromptTextarea();
    const form = input?.form;
    if (!input || !form || this.submitting || (options?.formElement && options.formElement !== form)) return false;
    const path = location.pathname;
    this.submitting = true;
    try {
      await inputChips.flushBeforeSubmit(this);
      const attachment = automatic?.attachment;
      if (attachment) await new Promise(resolve => setTimeout(resolve, 400));
      const expected =
        attachment?.note ?? (automatic && '---\n' + automatic.results.join('\n\n').replace(/\r\n?/g, '\n').trim());
      // React mounts and enables Send asynchronously after receiving the prompt.
      const deadline = Date.now() + (attachment ? 15000 : 5000);
      do {
        if (
          location.pathname !== path ||
          this.findPromptTextarea() !== input ||
          input.form !== form ||
          !input.value.trim() ||
          generating(form)
        )
          return false;
        if (
          automatic &&
          (this.batch ||
            !isCurrentTurn(automatic.turn) ||
            autonomousId() !== automatic.automation ||
            inputChips.hasPending() ||
            (attachment && !attachResultsAsFile()) ||
            !this.canSendResults(input, attachment?.file) ||
            input.value.trim() !== expected)
        )
          return false;
        const button = Array.from(form.querySelectorAll<HTMLButtonElement>(SEND)).find(
          el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length,
        );
        // Venice may clear the native input while showing an uploaded file chip.
        const attached =
          !attachment ||
          Array.from(form.querySelectorAll<HTMLInputElement>('input[type=file]')).some(
            field => field.files?.[0] === attachment.file,
          ) ||
          Array.from(form.querySelectorAll('*')).some(
            el => !el.contains(input) && el.textContent?.trim() === attachment.file.name,
          );
        // Agent chats show context usage as a permanent progressbar beside Send. Uploads appear outside that row.
        const row = button?.closest('[data-testid="minds-chat-input-actions"]') ?? button?.parentElement;
        const uploading = Array.from(form.querySelectorAll('[aria-busy="true"], [role="progressbar"]')).some(
          el => !row?.contains(el),
        );
        if (button && attached && !uploading) {
          button.click();
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      return false;
    } finally {
      this.submitting = false;
    }
  }

  async attachFile(file: File, options?: { inputElement?: HTMLInputElement }): Promise<boolean> {
    const field = this.findPromptTextarea()?.form?.querySelector<HTMLInputElement>(
      'input[type="file"][name="attachments"], [data-testid="minds-chat-dropzone"] input[type="file"]',
    );
    if (!field || field.disabled || (options?.inputElement && options.inputElement !== field)) return false;
    const transfer = new DataTransfer();
    transfer.items.add(file);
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
    this.syncComposerPopover();
  }

  private syncComposerPopover(): void {
    if (this.path !== location.pathname) {
      this.cancelBatch();
      onChatNavigation(this.path);
      this.path = location.pathname;
      inputChips.teardown();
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
    this.cancelBatch();
    this.observer?.disconnect();
    this.observer = undefined;
    this.removeComposerPopover();
    inputChips.teardown();
    await super.deactivate();
  }

  async cleanup(): Promise<void> {
    if (this.observer) await this.deactivate();
    await super.cleanup();
  }
}
