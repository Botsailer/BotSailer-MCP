// Shared by the Venice browser tests. Pages are local fixtures served at the real origin.
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve } = require('node:path');
const { chromium } = require('playwright');

const call = [
  { type: 'function_call_start', name: 'tool_lookup', call_id: 42 },
  { type: 'description', text: 'Look up a test tool' },
  { type: 'parameter', key: 'query', value: 'venice_test_tool' },
  { type: 'function_call_end', call_id: 42 },
]
  .map(line => JSON.stringify(line))
  .join('\n');

function renderVeniceChatFixture(agent) {
  const code = `<pre><code>${call}</code></pre>`;
  const transcript = agent
    ? `<div data-chat-turn-anchor="true"><div>
         <div role="group"><div class="assistant-content prose" id="user">${code}</div></div>
         <div><div class="assistant-content prose" id="reply"></div></div>
       </div></div>`
    : `<div class="chat-messages-content">
         <div data-message-content="true"><div data-testid="user-message"><div class="prose" id="user">${code}</div></div></div>
         <div data-message-content="true"><div class="prose" id="reply"></div></div>
       </div>`;
  const upload = agent
    ? '<div data-testid="minds-chat-dropzone"><input type="file"></div>'
    : '<input type="file" name="attachments">';
  // As on the live site: agent chats list waiting files, and keep a sent one in the hidden field.
  const controls = agent
    ? '<div data-testid="minds-chat-input-actions"><button type="button" data-testid="minds-chat-attach-button">Attach</button><span id="files"></span><div><div role="progressbar" aria-valuenow="4"></div><button type="submit" data-testid="minds-chat-send-button">Send</button></div></div>'
    : '<div><button type="submit" aria-label="Submit chat">Send</button></div>';
  return `<!doctype html><body><main style="width:540px;margin:50px auto">
    <form id="unrelated"><textarea></textarea><button type="submit">Save</button></form>
    <textarea aria-hidden="true" hidden></textarea>
    ${transcript}
    <form id="chat">${upload}<textarea name="prompt-textarea"></textarea>${controls}</form>
    </main><script>
      localStorage.setItem('botsailer-ui-store', JSON.stringify({
        state: { preferences: { autoDiscovery: false, autoInsertInstructions: false } }, version: 0
      }));
      window.sent = [];
      document.addEventListener('submit', e => {
        e.preventDefault();
        const box = e.target.querySelector('textarea');
        // Simulate clicks that Venice ignores.
        if (window.ignoreSends > 0) return void window.ignoreSends--;
        window.sent.push([e.target.id, box.value]);
        box.value = '';
        document.querySelector('#files')?.replaceChildren();
      });
      document.addEventListener('change', e => {
        const list = document.querySelector('#files');
        if (e.target.type !== 'file' || !list) return;
        list.replaceChildren(...Array.from(e.target.files, (file, i) => {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = '×';
          remove.dataset.testid = 'minds-chat-remove-attachment-file-' + (i + 1);
          remove.setAttribute('aria-label', 'Remove attachment ' + file.name);
          remove.onclick = () => remove.remove();
          return remove;
        }));
      });
    </script></body>`;
}

/**
 * A new install opens the welcome tab. On a slow machine it takes the foreground while a test loads its page,
 * and clicks in that page then hang. Wait for the extension to get that far, and close the tab.
 */
async function closeWelcomeTab(context) {
  const deadline = Date.now() + 30000;
  for (;;) {
    const welcome = context.pages().find(page => page.url().includes('/options/index.html'));
    if (welcome) return welcome.close();
    if (Date.now() > deadline) throw new Error('The extension did not open its welcome tab.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

/** Simulate site access only in a temporary extension/profile. All pages use local fixtures. */
async function launchWithSiteAccess(t, body, helperUrl) {
  const ext = fs.mkdtempSync(resolve(tmpdir(), 'botsailer-browser-'));
  fs.cpSync(resolve(__dirname, '../dist'), ext, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(resolve(ext, 'manifest.json'), 'utf8'));
  manifest.host_permissions.push('<all_urls>');
  delete manifest.optional_host_permissions;
  fs.writeFileSync(resolve(ext, 'manifest.json'), JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    viewport: { width: 1920, height: 1000 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
      // Nothing may leave the machine, even if a request escapes the route below.
      // A test's own helper listens on 127.0.0.1. The user's helper on localhost:3006 stays out of reach.
      '--host-resolver-rules=MAP * ~NOTFOUND' + (helperUrl ? ', EXCLUDE 127.0.0.1' : ''),
    ],
  });
  t.after(async () => {
    await context.close();
    fs.rmSync(ext, { recursive: true, force: true });
  });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (helperUrl && url.origin === new URL(helperUrl).origin) return route.continue();
    return route.fulfill({
      contentType: 'text/html',
      body: url.hostname === 'venice.ai' ? renderVeniceChatFixture(url.pathname.includes('/agent')) : body(url),
    });
  });
  // A tab the extension opens starts loading before Playwright can intercept it. Load it a moment later.
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async options => {
      const tab = await create({ ...options, url: 'about:blank' });
      await new Promise(resolve => setTimeout(resolve, 300));
      return chrome.tabs.update(tab.id, { url: options.url });
    };
  });
  await closeWelcomeTab(context);
  if (helperUrl) {
    const options = await context.newPage();
    await options.goto(new URL('/options/index.html', worker.url()).href);
    await options.evaluate(
      uri =>
        chrome.runtime.sendMessage({
          type: 'mcp:update-server-config',
          origin: 'options',
          payload: { config: { uri } },
        }),
      helperUrl,
    );
    await options.close();
  }
  return context;
}

const block = (name, id, params = {}) =>
  [
    { type: 'function_call_start', name, call_id: id },
    ...Object.entries(params).map(([key, value]) => ({ type: 'parameter', key, value })),
    { type: 'function_call_end', call_id: id },
  ]
    .map(line => JSON.stringify(line))
    .join('\n');

const sentCount = page => page.evaluate(() => window.sent.length);
const waitForSent = (page, n) => page.waitForFunction(count => window.sent.length >= count, n);

const lastSent = page => page.evaluate(() => window.sent.at(-1)[1]);

/** Append a turn holding these tool calls, as the site does after a message is sent. */
const addTurn = (page, text) =>
  page.evaluate(text => {
    document.querySelector('#chat textarea').value = '';
    const turn = document.createElement('div');
    turn.dataset.chatTurnAnchor = 'true';
    turn.innerHTML = '<div><div role="group">Message</div><div><pre></pre></div></div>';
    turn.querySelector('pre').textContent = text;
    document.querySelector('main').insertBefore(turn, document.querySelector('#chat'));
  }, text);

async function openAutonomousChat(context, path = '/chat/agent/demo') {
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto('https://venice.ai' + path);
  await turnOnAutonomous(page);
  return page;
}

async function turnOnAutonomous(page) {
  await page.locator('#chat .mcp-main-button').click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('label[for="autonomous-toggle"]').click();
  await page.locator('#autonomous-toggle:checked').waitFor({ state: 'attached' });
  await page.locator('.mcp-close-button').first().click();
}

module.exports = {
  call,
  block,
  addTurn,
  sentCount,
  waitForSent,
  lastSent,
  openAutonomousChat,
  turnOnAutonomous,
  renderVeniceChatFixture,
  closeWelcomeTab,
  launchWithSiteAccess,
};
