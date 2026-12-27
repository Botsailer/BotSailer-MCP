import { isBrowserToolName } from '@extension/storage';
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { useStorage } from '@extension/shared';
import { AI_PLATFORMS, browserBridgeStorage } from '@extension/storage';
import { isWindowsHelper } from '@src/lib';
import { getConnectionStatus, getServerConfig, getTools, trackStep, type ConnectionType } from '@src/mcp';
import { cautionClass, CopyBox, linkClass, mutedClass, Page, primaryButtonClass } from '@src/ui';

const Step = ({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) => (
  <li className="flex gap-4">
    <span
      aria-hidden="true"
      className={
        'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ' +
        (done ? 'bg-green-700 text-white' : 'bg-neutral-200 dark:bg-neutral-800')
      }>
      {done ? '✓' : n}
    </span>
    <div className="flex min-w-0 flex-1 flex-col gap-3">
      <h2 className="text-base font-semibold leading-7">{title}</h2>
      {children}
    </div>
  </li>
);

const OpenChat = () => {
  const platform = AI_PLATFORMS[useStorage(browserBridgeStorage).defaultAiPlatform];
  return (
    <a className={primaryButtonClass + ' self-start'} href={platform.newChatUrl} target="_blank" rel="noreferrer">
      Open {platform.label}
    </a>
  );
};

/** Optional second step (options/index.html#computer): run the helper program on this computer. */
const Computer = () => {
  const [type, setType] = useState<ConnectionType>('sse');
  const [uri, setUri] = useState('http://localhost:3006/sse');
  const windowsHelper = isWindowsHelper(navigator.platform, type, uri);
  const [connected, setConnected] = useState(false);
  const [hint, setHint] = useState('');
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    trackStep('computer_opened');
    getServerConfig()
      .then(c => {
        setType(c.connectionType);
        setUri(c.uri);
      })
      .catch(() => {});
  }, []);

  // Live check: the background retries on each ask, so this also connects as soon as the program is up.
  useEffect(() => {
    let alive = true;
    const poll = () =>
      getConnectionStatus()
        .then(async s => {
          if (!alive) return;
          setConnected(s.isConnected);
          // The generic "nothing is running" hint repeats the waiting line: show only specific ones.
          setHint(s.isConnected || !s.error || /^The computer connection is not running/.test(s.error) ? '' : s.error);
          if (s.isConnected) {
            const t = await getTools().catch(() => null);
            // The built-in browser_* ones are always there, so they do not count.
            if (alive && t) setCount(t.filter(x => !isBrowserToolName(String((x as { name?: string }).name))).length);
          }
        })
        .catch(() => {});
    poll();
    const iv = setInterval(poll, 3000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, []);

  return (
    <Page
      title="Connect your computer"
      footer={
        <p className="flex flex-wrap justify-center gap-x-4 gap-y-1">
          <a className={linkClass} href="#welcome">
            Browser help
          </a>
          <a className={linkClass} href="#settings">
            Settings
          </a>
        </p>
      }>
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Connect apps and files on your computer</h1>
        <p className="text-lg leading-relaxed text-neutral-600 dark:text-neutral-300">
          {windowsHelper
            ? 'Use the Windows helper to work with a local project.'
            : 'Optional. Connect a trusted MCP server.'}
        </p>
      </div>

      <ol className="flex flex-col gap-8">
        {windowsHelper && (
          <Step n={1} title="Open BotSailer.exe" done={connected}>
            <p className={mutedClass}>
              In your copy of BotSailer, open the <code>build</code> folder. Double-click the helper and choose your
              project, or drag the project folder onto the EXE. Keep its window open.
            </p>
            <p className={cautionClass}>
              Type Y in the helper to allow one request or press Enter to decline. In Venice Autonomous mode, AUTO
              trusts the chat for this connection. Type MANUAL to revoke. Only run commands in trusted projects. Scripts
              run with your Windows account permissions.
            </p>
          </Step>
        )}
        {!windowsHelper && (
          <Step n={1} title="Start your MCP server" done={connected}>
            <p className={mutedClass}>
              Run your trusted MCP server with the {type} transport. Use the address below or change the connection in
              Settings. Keep the server running while you use BotSailer.
            </p>
            <CopyBox text={uri} />
          </Step>
        )}
        <Step n={2} title="Check the connection" done={connected}>
          <div role="status" className="flex flex-col gap-2">
            {connected ? (
              <p className="text-sm font-medium text-green-700 dark:text-green-400">
                Connected{count ? `. ${count} actions from your computer are ready` : ''}.
              </p>
            ) : (
              <p className={mutedClass}>Waiting for your computer. This page checks every few seconds.</p>
            )}
            {connected && count === 0 ? (
              <p className={cautionClass}>Nothing was shared yet. Look at the terminal window for errors.</p>
            ) : null}
            {hint ? <p className={cautionClass}>{hint}</p> : null}
          </div>
          {connected ? (
            <Suspense fallback={null}>
              <OpenChat />
            </Suspense>
          ) : (
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Looking at {uri}.{' '}
              <a className={linkClass} href="#advanced">
                Change the address
              </a>
            </p>
          )}
        </Step>
      </ol>
    </Page>
  );
};

export default Computer;
