/**
 * Tabs an Autonomous chat opened for itself. They close once their content has been read. Tabs the
 * user opened, switched to, or that the AI clicked or typed in are never closed this way.
 */
type OpenedTabs = Record<string, { focused: boolean }>;

// In session storage: the worker can be stopped between two tool calls.
const storageKey = (chatTabId: number) => `botsailer:opened:${chatTabId}`;

async function load(chatTabId: number): Promise<OpenedTabs> {
  const key = storageKey(chatTabId);
  return (await chrome.storage.session.get<Record<string, OpenedTabs>>(key))[key] ?? {};
}
const save = (chatTabId: number, tabs: OpenedTabs) => chrome.storage.session.set({ [storageKey(chatTabId)]: tabs });

export const forgetOpenedTabs = (chatTabId: number) => chrome.storage.session.remove(storageKey(chatTabId));

/** Open a tab beside the chat. */
export async function openForChat(chat: chrome.tabs.Tab, url: string, focused: boolean): Promise<chrome.tabs.Tab> {
  const tab = await chrome.tabs.create({ url, active: focused, windowId: chat.windowId, openerTabId: chat.id });
  if (tab.id != null) await save(chat.id!, { ...(await load(chat.id!)), [tab.id]: { focused } });
  return tab;
}

/** The AI brought this tab to the front, so closing it should bring the chat back. */
export async function markFocused(chat: chrome.tabs.Tab, tabId: number): Promise<void> {
  const tabs = await load(chat.id!);
  if (tabs[tabId]) await save(chat.id!, { ...tabs, [tabId]: { focused: true } });
}

/** The tab now holds state worth keeping, such as a filled form. */
export async function keepOpen(chat: chrome.tabs.Tab, tabId: number): Promise<void> {
  const { [tabId]: kept, ...rest } = await load(chat.id!);
  if (kept) await save(chat.id!, rest);
}

/** Close a tab this chat opened and return to the chat if the tab was in front. False if it stays open. */
export async function closeForChat(chat: chrome.tabs.Tab, tabId: number): Promise<boolean> {
  const opened = (await load(chat.id!))[tabId];
  if (!opened) return false;
  const tab = await chrome.tabs.get(tabId);
  if (tab.active && !opened.focused) return false; // the user switched to it and may be reading
  if (tab.active) {
    await chrome.tabs.update(chat.id!, { active: true });
    if (tab.windowId !== chat.windowId) await chrome.windows.update(chat.windowId, { focused: true });
  }
  await chrome.tabs.remove(tabId);
  await keepOpen(chat, tabId); // drops the record
  return true;
}
