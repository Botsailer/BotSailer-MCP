import { useEffect, useState } from 'react';
import {
  checkForUpdate,
  describeUpdate,
  readState,
  RELEASE_PAGE,
  STORAGE_KEY,
  type UpdateState,
} from '@extension/shared/lib/self-update';
import { buttonClass, linkClass, mutedClass, primaryButtonClass } from '@src/ui';

const useUpdateState = () => {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    const load = () => void readState().then(setState);
    const onChange = (changes: Record<string, unknown>) => {
      if (STORAGE_KEY in changes) load();
    };
    load();
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);
  return state;
};

/** Shown on top of the extension's pages while there is something to update. */
export const UpdateNotice = () => {
  const state = useUpdateState();
  const update = state && describeUpdate(state);
  if (!update) return null;
  const restart = update.kind === 'restart';
  return (
    <section
      role="status"
      className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-teal-700/40 bg-teal-50 p-5 dark:bg-teal-950/40">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <h2 className="text-sm font-semibold">
          {restart ? `Restart to finish the update to ${update.version}` : `BotSailer ${update.version} is available`}
        </h2>
        <p className={mutedClass}>
          {restart
            ? 'This page closes. Then reload the AI chats you have open.'
            : 'On Windows, open BotSailer.exe and choose “Update and restart”. It updates the extension it installed too. Otherwise, download the new version.'}
        </p>
      </div>
      {restart ? (
        <button type="button" className={primaryButtonClass} onClick={() => chrome.runtime.reload()}>
          Restart extension
        </button>
      ) : (
        <a className={primaryButtonClass} href={RELEASE_PAGE} target="_blank" rel="noreferrer">
          Open download page
        </a>
      )}
    </section>
  );
};

/** The version line in Settings. */
export const VersionRow = () => {
  const state = useUpdateState();
  const [busy, setBusy] = useState(false);
  const update = state && describeUpdate(state);
  const check = async () => {
    setBusy(true);
    await checkForUpdate({ now: true });
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p role="status" className="text-xs text-neutral-500 dark:text-neutral-400">
        Version {chrome.runtime.getManifest().version}
        {update
          ? `. ${update.version} is available.`
          : state?.failed
            ? '. Could not reach GitHub to check for updates.'
            : state?.nextCheck
              ? ', up to date'
              : ''}
        <a className={linkClass + ' ml-3'} href={RELEASE_PAGE} target="_blank" rel="noreferrer">
          Releases
        </a>
      </p>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void check()}>
        {busy ? 'Checking' : 'Check for updates'}
      </button>
    </div>
  );
};
