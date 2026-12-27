// pnpm exec playwright install chromium && pnpm build && pnpm test:venice
// Serve local fixtures at the real origin so Chromium exercises the manifest and isolated content script.
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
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
  const controls = agent
    ? '<div data-testid="minds-chat-input-actions"><button type="button">Attach</button><div><button type="submit" data-testid="minds-chat-send-button">Send</button></div></div>'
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
        window.sent.push([e.target.id, e.target.querySelector('textarea').value]);
      });
    </script></body>`;
}

test('Venice extension integration', async t => {
  const ext = resolve(__dirname, '../dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    viewport: { width: 1920, height: 1000 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  t.after(() => context.close());
  await context.route('https://venice.ai/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: renderVeniceChatFixture(route.request().url().includes('/agent')),
    }),
  );

  for (const kind of ['text', 'agent']) {
    await t.test(kind, async t => {
      const page = await context.newPage();
      t.after(() => page.close());
      page.setDefaultTimeout(10000);
      await page.goto(`https://venice.ai/chat/${kind}`);
      const tools = page.locator('#chat .mcp-main-button');
      await tools.waitFor();
      await page.locator('#mcp-sidebar-shadow-host').waitFor({ state: 'attached' });
      const prompt = page.locator('textarea[name="prompt-textarea"]');
      await prompt.fill('My existing draft');

      // Exercise the adapter in the extension's isolated world, including the native file field.
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const inserted = await worker.evaluate(async url => {
        const tab = (await chrome.tabs.query({})).find(t => t.url === url);
        const [result] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: async () => {
            const adapter = window.pluginRegistry.getActivePlugin();
            return [
              await adapter.attachFile(new File(['sample'], 'instructions.txt', { type: 'text/plain' })),
              await adapter.insertText('MCP test instructions', { source: 'instructions' }),
            ];
          },
        });
        return result.result;
      }, page.url());
      assert.deepEqual(inserted, [true, true]);
      assert.equal(await page.locator('#chat input[type=file]').evaluate(el => el.files[0].name), 'instructions.txt');

      // The recovery scan must ignore a quoted example in the user turn.
      await page.evaluate(text => {
        const user = document.querySelector('#user pre');
        document.dispatchEvent(new CustomEvent('render-function-call', { detail: { element: user } }));
        const pre = document.createElement('pre');
        pre.appendChild(document.createElement('code')).textContent = text;
        document.querySelector('#reply').append(pre);
      }, call);
      await page.locator('#reply .execute-button').click();
      assert.equal(await page.locator('#user .function-block').count(), 0);
      assert.equal(await page.locator('.function-block').count(), 1);
      await page.locator('#reply .insert-result-button').first().click();
      const chips = page.locator('#chat #mcp-input-chips-host .chip');
      await chips.nth(1).waitFor();
      assert.equal(await prompt.inputValue(), 'My existing draft');
      assert.equal(await chips.count(), 2);
      if (kind === 'agent') await prompt.press('Enter');
      else await page.locator('#chat button[type=submit]').click();
      await page.waitForFunction(() => window.sent.length > 0);
      const sent = await page.evaluate(() => window.sent);
      assert.equal(sent.length, 1);
      assert.equal(sent[0][0], 'chat');
      assert.equal(sent[0][1].split('MCP test instructions').length, 2);
      assert.match(sent[0][1], /^My existing draft\n/);
      assert.match(sent[0][1], /<function_result call_id="42">/);
      assert.match(sent[0][1], /No tools match "venice_test_tool"/);
      assert.equal(await chips.count(), 0);
      assert.equal(await page.locator('#unrelated textarea').inputValue(), '');

      await page.locator('#reply .insert-result-button').first().click();
      await chips.first().waitFor();
      await page.evaluate(() => {
        history.pushState({}, '', location.pathname + '/xNeBxbs');
        const form = document.querySelector('#chat');
        form.querySelector('[data-venice-mcp]').remove();
        // The form and chip bar stay mounted, as on in-page navigation.
      });
      await tools.waitFor();
      assert.equal(await tools.count(), 1);
      assert.equal(await chips.count(), 0);
      await page.evaluate(() => {
        const form = document.querySelector('#chat');
        const next = form.cloneNode(true);
        next.querySelector('[data-venice-mcp]').remove();
        form.replaceWith(next);
      });
      await tools.waitFor();
      assert.equal(await tools.count(), 1);
    });
  }

  for (const kind of ['text', 'agent']) {
    await t.test(
      kind + ' auto mode batches results, waits for Send, accepts repeated IDs and protects drafts',
      async t => {
        const page = await context.newPage();
        t.after(() => page.close());
        page.setDefaultTimeout(18000);
        await page.goto('https://venice.ai/chat/' + kind + '/conversation');
        await page.locator('#chat .mcp-main-button').click();
        await page.locator('label[for="auto-execute-toggle"]').click();
        assert.ok(await page.locator('#auto-insert-toggle').isChecked());
        assert.ok(await page.locator('#auto-submit-toggle').isChecked());
        await page.locator('.mcp-close-button').first().click();
        const lookup = (query, id) =>
          [
            { type: 'function_call_start', name: 'tool_lookup', call_id: id },
            { type: 'parameter', key: 'query', value: query },
            { type: 'function_call_end', call_id: id },
          ]
            .map(line => JSON.stringify(line))
            .join('\n');
        const nextTurn = async (text, first = false) =>
          page.evaluate(
            ({ text, first }) => {
              let reply = document.querySelector('#reply');
              if (!first) {
                const turn = reply.closest('[data-chat-turn-anchor], [data-message-content]');
                const copy = turn.cloneNode(true);
                reply = copy.querySelector('#reply');
                reply.id = 'next-reply';
                reply.replaceChildren();
                turn.parentElement.append(copy);
              }
              const pre = document.createElement('pre');
              pre.textContent = text;
              reply.append(pre);
            },
            { text, first },
          );
        const button = page.locator('#chat button[type=submit]');
        await button.evaluate(b => b.setAttribute('aria-label', 'Stop generating'));
        await nextTurn([lookup('all tools list', 1), lookup('*', 2), lookup('tab', 3)].join('\n'), true);
        await page.locator('#reply .exec-success').nth(2).waitFor();
        await page.waitForTimeout(1000);
        assert.equal(await page.evaluate(() => window.sent.length), 0);
        await button.evaluate(b => b.setAttribute('aria-label', 'Submit chat'));
        await page.waitForFunction(() => window.sent.length === 1);
        const first = (await page.evaluate(() => window.sent))[0][1];
        assert.deepEqual(
          [...first.matchAll(/<function_result call_id="(\d+)">/g)].map(m => m[1]),
          ['1', '2', '3'],
        );
        assert.equal(first.match(/Computer (?:dis)?connected\./g)?.length, 2);
        assert.doesNotMatch(first, /No tools match "(\*|all tools list)"/);
        await page.locator('#chat textarea').fill('');
        await nextTurn(lookup('all tools list', 1));
        await page.waitForFunction(() => window.sent.length === 2);
        await page.locator('#chat textarea').fill('Private draft');
        await nextTurn(lookup('venice_test_tool', 1));
        await page.locator('#chat #mcp-input-chips-host .chip').first().waitFor();
        await page.waitForTimeout(500);
        assert.equal(await page.locator('#chat textarea').inputValue(), 'Private draft');
        assert.equal(await page.evaluate(() => window.sent.length), 2);
        assert.equal(await page.locator('#user .function-block').count(), 0);
      },
    );
  }
});
