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
  'button[type="submit"]:not([aria-label*="stop" i]):is([aria-label="Submit chat"], [data-testid="minds-chat-send-button"], [aria-label="Send message"])';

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

  async submitForm(options?: { formElement?: HTMLFormElement }): Promise<boolean> {
    const input = this.findPromptTextarea();
    const form = input?.form;
    if (!input || !form || this.submitting || (options?.formElement && options.formElement !== form)) return false;
    const path = location.pathname;
    this.submitting = true;
    try {
      await inputChips.flushBeforeSubmit(this);
      // A rerender may have changed the chat or replaced Send with Stop.
      if (location.pathname !== path || this.findPromptTextarea() !== input || !input.value.trim()) return false;
      const button = form.querySelector<HTMLButtonElement>(SEND);
      if (
        !button ||
        button.disabled ||
        button.getAttribute('aria-disabled') === 'true' ||
        !button.getClientRects().length
      )
        return false;
      button.click();
      return true;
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
      this.path = location.pathname;
      inputChips.teardown();
    }
    if (this.mount?.host.isConnected && this.isSupported()) return;
    this.removeComposerPopover();
    const form = this.findPromptTextarea()?.form;
    if (!form) return;
    const actions = form.querySelector('[data-testid="minds-chat-input-actions"]');
    const send = form.querySelector(SEND);
    const row = actions ?? send?.parentElement;
    if (!row) return;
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
