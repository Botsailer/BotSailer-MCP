// An extension that was loaded from a folder gets no updates from a store. It looks for a newer release on GitHub,
// and for newer files in its own folder, which BotSailer.exe replaces when it updates itself.
const LATEST_RELEASE = 'https://api.github.com/repos/Botsailer/BotSailer-MCP/releases/latest';
const RELEASE_PAGE = 'https://github.com/Botsailer/BotSailer-MCP/releases/latest';
const STORAGE_KEY = 'botsailer-update';
const CHECK_EVERY_MS = 6 * 3600_000;
const RETRY_AFTER_MS = 30 * 60_000;

interface UpdateState {
  /** When to ask GitHub again. */
  nextCheck: number;
  /** The newest released version, as of the last successful check. */
  latest?: string;
  /** The version in the extension's folder when it differs from the running one. A restart loads it. */
  onDisk?: string;
  /** Restarted for this version already. Stops a loop if the browser keeps the old files. */
  restartedFor?: string;
  failed?: boolean;
}

const isNewer = (candidate: string, current: string): boolean => {
  const [a, b] = [candidate, current].map(text => text.split('.').map(Number));
  const at = a.findIndex((part, i) => part !== (b[i] ?? 0));
  return at >= 0 && a[at] > (b[at] ?? 0);
};

const runningVersion = () => chrome.runtime.getManifest().version;

const readState = async (): Promise<UpdateState> => {
  const stored = await chrome.storage.local.get<Record<string, UpdateState | undefined>>(STORAGE_KEY);
  return stored[STORAGE_KEY] ?? { nextCheck: 0 };
};

const versionOnDisk = async (): Promise<string | undefined> => {
  try {
    const response = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    const { version } = (await response.json()) as { version?: string };
    return version && version !== runningVersion() ? version : undefined;
  } catch {
    return undefined; // The files are being replaced right now.
  }
};

/** What to tell the user. An update of the files comes first, because it only needs a restart. */
const describeUpdate = (state: UpdateState): { kind: 'restart' | 'download'; version: string } | null => {
  if (state.onDisk && state.onDisk !== runningVersion()) return { kind: 'restart', version: state.onDisk };
  if (state.latest && isNewer(state.latest, runningVersion())) return { kind: 'download', version: state.latest };
  return null;
};

/** Look for updates. GitHub is asked at most every 6 hours unless the user asks. */
const checkForUpdate = async ({ now = false } = {}): Promise<UpdateState> => {
  let found: Partial<UpdateState> = {};
  if (now || Date.now() >= (await readState()).nextCheck) {
    try {
      const response = await fetch(LATEST_RELEASE, {
        headers: { Accept: 'application/vnd.github+json' },
        credentials: 'omit',
        signal: AbortSignal.timeout(15_000),
      });
      // GitHub answers 404 while the project has no release.
      if (!response.ok && response.status !== 404) throw new Error(`GitHub answered ${response.status}`);
      const { tag_name: tag } = (await response.json()) as { tag_name?: string };
      const latest = /^v(\d+\.\d+\.\d+)$/.exec(tag ?? '')?.[1];
      found = { latest, failed: false, nextCheck: Date.now() + CHECK_EVERY_MS };
    } catch {
      found = { failed: true, nextCheck: Date.now() + RETRY_AFTER_MS };
    }
  }
  // Settings and the background both check. Read again, so a slow answer does not bring back an old state.
  const onDisk = await versionOnDisk();
  const state = { ...(await readState()), ...found, onDisk };
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
  return state;
};

/** For the background: check, mark the toolbar icon, and restart by itself when that disturbs nobody. */
const runUpdateCheck = async (): Promise<void> => {
  const state = await checkForUpdate();
  const update = describeUpdate(state);
  await chrome.action.setBadgeText({ text: update ? 'new' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#0f766e' });
  if (update?.kind !== 'restart' || state.restartedFor === update.version) return;
  // Open chats lose the extension until they are reloaded, so those wait for the user.
  const inUse = await chrome.tabs.query({
    url: [...(chrome.runtime.getManifest().host_permissions ?? []), chrome.runtime.getURL('*')],
  });
  if (inUse.length) return;
  await chrome.storage.local.set({ [STORAGE_KEY]: { ...state, restartedFor: update.version } });
  chrome.runtime.reload();
};

export { RELEASE_PAGE, STORAGE_KEY, checkForUpdate, describeUpdate, isNewer, readState, runUpdateCheck };
export type { UpdateState };
