// Autonomous on sites other than Venice. Run "pnpm build" first. Pages are local fixtures served at the real origin.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { block, lastSent, launchWithSiteAccess, sentCount, waitForSent } = require('./venice-fixture.cjs');

const sites = {
  ChatGPT: {
    home: 'https://chatgpt.com/',
    chat: id => '/c/' + id,
    user: 'data-message-author-role="user"',
    composer: `<form id="chat"><input type="file" multiple>
      <button type="button" data-testid="composer-plus-btn" aria-label="Add files">+</button>
      <div id="prompt-textarea" class="ProseMirror" contenteditable="true"></div>
      <button type="submit" data-testid="send-button">Send</button></form>`,
  },
  DeepSeek: {
    home: 'https://chat.deepseek.com/',
    chat: id => '/a/chat/s/' + id,
    user: 'class="_9663006"',
    composer: `<div id="chat" class="aaff8b8f"><div class="_24fad49"><textarea placeholder="Message DeepSeek"></textarea></div>
      <div class="ec4f5d61"><input type="file"><div id="send" role="button" class="ds-button--primary">Send</div></div></div>`,
  },
};

/** A small single-page chat app: a sent message gets a bubble, and a new chat gets its address a moment later. */
const page = (site, chatPath) => `<!doctype html><body><main style="width:600px;margin:60px auto">
  <nav><button id="other">Other chat</button></nav><div id="log"></div>${site.composer}</main><script>
  localStorage.setItem('botsailer-ui-store', JSON.stringify({
    state: { preferences: { autoDiscovery: false, autoInsertInstructions: false } }, version: 0 }));
  window.sent = []; window.files = [];
  const log = document.getElementById('log');
  const box = document.querySelector('textarea, #prompt-textarea');
  window.say = (user, text) => {
    const turn = document.createElement('div');
    turn.innerHTML = user ? '<div ${site.user}></div>' : '<div class="reply"><pre></pre></div>';
    (user ? turn.firstChild : turn.querySelector('pre')).textContent = text;
    log.append(turn);
  };
  // ProseMirror takes pasted text from the event itself.
  if (!('value' in box))
    box.addEventListener('paste', e => {
      e.preventDefault();
      box.append(e.clipboardData.getData('text/plain'));
    });
  const send = e => {
    e.preventDefault();
    const text = 'value' in box ? box.value : box.innerText;
    if (!text.trim()) return;
    window.sent.push(['chat', text]);
    window.files.push(...Array.from(document.querySelector('input[type=file]').files, f => f.type));
    document.querySelector('input[type=file]').value = '';
    if ('value' in box) box.value = ''; else box.textContent = '';
    say(true, text);
    if (location.pathname === '/') setTimeout(() => history.pushState({}, '', '${chatPath}'), 300);
  };
  document.querySelector('form')?.addEventListener('submit', send);
  document.getElementById('send')?.addEventListener('click', send);
  document.getElementById('other').onclick = () => {
    log.replaceChildren();
    history.pushState({}, '', '${site.chat('other')}');
    say(true, 'Hi');
    say(false, ${JSON.stringify(block('tool_lookup', 1, { query: 'other_chat' }))});
  };
  if (location.pathname !== '/') {
    say(true, 'Earlier question');
    say(false, ${JSON.stringify(block('tool_lookup', 1, { query: 'old_call' }))});
  }
  </script></body>`;

async function openChat(context, site, address) {
  const tab = await context.newPage();
  tab.setDefaultTimeout(15000);
  await tab.goto(new URL(address, site.home).href);
  await tab.locator('#mcp-popover-container button').first().click();
  tab.once('dialog', dialog => dialog.accept());
  await tab.locator('label[for="autonomous-toggle"]').click();
  await tab.locator('#autonomous-toggle:checked').waitFor({ state: 'attached' });
  await tab.locator('.mcp-close-button').first().click();
  return tab;
}
const reply = (tab, text) => tab.evaluate(text => window.say(false, text), text);

test('Autonomous works on every supported site', { concurrency: 3 }, async t => {
  const cases = Object.entries(sites).map(([name, site]) =>
    t.test(name, async t => {
      const context = await launchWithSiteAccess(t, () => page(site, site.chat('new')));
      // An existing chat: earlier calls stay as they are, new ones run and their results are sent.
      const tab = await openChat(context, site, site.chat('first'));
      await tab.waitForTimeout(2500);
      assert.equal(await sentCount(tab), 0, 'A call from before Autonomous must not run');
      await reply(tab, block('tool_lookup', 2, { query: 'first_new' }));
      await waitForSent(tab, 1);
      assert.match(await lastSent(tab), /<function_result call_id="2">/);
      await reply(tab, block('tool_lookup', 3, { query: 'second_new' }));
      await waitForSent(tab, 2);
      assert.match(await lastSent(tab), /<function_result call_id="3">/);
      assert.doesNotMatch(JSON.stringify(await tab.evaluate(() => window.sent)), /old_call/);

      // Another chat was never approved.
      await tab.locator('#other').click();
      await tab.waitForTimeout(3000);
      assert.equal(await sentCount(tab), 2, 'Autonomous ends with its chat');

      // A new chat gets its address after the first message and stays approved.
      const fresh = await openChat(context, site, '/');
      const box = fresh.locator('#chat textarea, #prompt-textarea');
      await box.click();
      await fresh.keyboard.type('Look around');
      await fresh.locator('#send, [data-testid="send-button"]').click();
      await waitForSent(fresh, 1);
      await fresh.waitForURL('**' + site.chat('new'));
      await reply(fresh, block('tool_lookup', 1, { query: 'in_new_chat' }));
      await waitForSent(fresh, 2);
      assert.match(await lastSent(fresh), /<function_result call_id="1">/);
    }),
  );

  cases.push(
    t.test('attaches a screenshot to the chat', async t => {
      const { ProjectWorkspace } = await import('../desktop/tools/workspace-files.mjs');
      const { createLocalMcpServer } = await import('../desktop/local-mcp-server.mjs');
      const temp = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-screen-'));
      const image = fs.readFileSync(path.resolve('chrome-extension/public/icon-34.png')).toString('base64');
      const screen = { call: async () => ({ text: 'Screenshot of the main monitor', image }) };
      const workspace = new ProjectWorkspace(temp, path.join(temp, 'Recovery'));
      const server = createLocalMcpServer(workspace, () => true, { screen });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => {
        server.stop();
        fs.rmSync(temp, { recursive: true, force: true });
      });
      const site = sites.ChatGPT;
      const helper = `http://127.0.0.1:${server.address().port}/sse`;
      const context = await launchWithSiteAccess(t, () => page(site, site.chat('new')), helper);
      const tab = await openChat(context, site, site.chat('first'));
      await reply(tab, block('take_screenshot', 5));
      await waitForSent(tab, 1);
      assert.match(await lastSent(tab), /Screenshot of the main monitor/);
      assert.deepEqual(await tab.evaluate(() => window.files), ['image/jpeg']);
    }),
  );
  await Promise.all(cases);
});
