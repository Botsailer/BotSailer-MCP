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
    ? '<div data-testid="minds-chat-input-actions"><button type="button">Attach</button><div><div role="progressbar" aria-valuenow="4"></div><button type="submit" data-testid="minds-chat-send-button">Send</button></div></div>'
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
      if (kind === 'agent') {
        // The context usage ring beside Send is always there. An upload still delays sending.
        await page.evaluate(() => {
          const upload = document.createElement('div');
          upload.id = 'uploading';
          upload.setAttribute('role', 'progressbar');
          document.querySelector('[data-testid="minds-chat-dropzone"]').append(upload);
        });
        await prompt.press('Enter');
        await page.waitForTimeout(900);
        assert.equal(await page.evaluate(() => window.sent.length), 0);
        await page.evaluate(() => document.querySelector('#uploading').remove());
      } else await page.locator('#chat button[type=submit]').click();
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
        // Empty prompts show Voice. Send appears only after a controlled input update.
        await button.evaluate(b => {
          const voice = document.createElement('button');
          voice.type = 'button';
          voice.setAttribute('aria-label', 'Voice mode');
          voice.onclick = () => {
            window.voiceClicked = true;
          };
          b.replaceWith(voice);
          document.querySelector('#chat textarea').addEventListener(
            'input',
            () => {
              b.setAttribute('aria-label', 'Send');
              b.disabled = true;
              setTimeout(() => voice.replaceWith(b), 450);
              setTimeout(() => {
                b.disabled = false;
              }, 750);
            },
            { once: true },
          );
        });
        await page.waitForFunction(() => window.sent.length === 1);
        assert.equal(await page.evaluate(() => !!window.voiceClicked), false);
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

test('Venice Autonomous batches tab reads and search errors and expires on navigation', async t => {
  // Simulate site access only in a temporary extension/profile. All pages use local fixtures.
  const fs = require('node:fs');
  const ext = fs.mkdtempSync(resolve(require('node:os').tmpdir(), 'botsailer-browser-'));
  fs.cpSync(resolve(__dirname, '../dist'), ext, { recursive: true });
  const manifest = require(resolve(ext, 'manifest.json'));
  manifest.host_permissions.push('<all_urls>');
  delete manifest.optional_host_permissions;
  fs.writeFileSync(resolve(ext, 'manifest.json'), JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    viewport: { width: 1920, height: 1000 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
  });
  t.after(async () => {
    await context.close();
    fs.rmSync(ext, { recursive: true, force: true });
  });
  await context.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    return route.fulfill({
      contentType: 'text/html',
      body: host === 'venice.ai' ? renderVeniceChatFixture(true) : '<title>Fixture tab</title>',
    });
  });
  const tab = await context.newPage();
  await tab.goto('https://example.org/');
  const page = await context.newPage();
  page.setDefaultTimeout(18000);
  await page.goto('https://venice.ai/chat/agent/demo');
  await page.locator('#chat .mcp-main-button').click();
  const toggle = page.locator('label[for="autonomous-toggle"]');
  page.once('dialog', dialog => dialog.dismiss());
  await toggle.click();
  assert.equal(await page.locator('#autonomous-toggle').isChecked(), false);
  page.once('dialog', dialog => dialog.accept());
  await toggle.click();
  await page.locator('#autonomous-toggle:checked').waitFor({ state: 'attached' });
  await page.locator('.mcp-close-button').first().click();
  await page.evaluate(() => {
    const pre = document.createElement('pre');
    pre.textContent = [
      { type: 'function_call_start', name: 'browser_list_tabs', call_id: 1 },
      { type: 'function_call_end', call_id: 1 },
      { type: 'function_call_start', name: 'web_search', call_id: 2 },
      // Invalid by design. Verify the search handler runs without sending a query to Bing.
      { type: 'parameter', key: 'query', value: 'x'.repeat(501) },
      { type: 'function_call_end', call_id: 2 },
    ]
      .map(l => JSON.stringify(l))
      .join('\n');
    document.querySelector('#reply').append(pre);
  });
  await page.waitForFunction(() => window.sent.length);
  const sent = await page.evaluate(() => window.sent);
  assert.equal(sent.length, 1);
  assert.match(sent[0][1], /Fixture tab/);
  assert.match(sent[0][1], /Could not use this search query/);
  assert.equal(await page.locator('#reply .always-allow-button').count(), 0);
  assert.equal(await page.locator('#reply .execute-button').first().innerText(), 'Run again');
  await page.locator('#chat .mcp-main-button').click();
  await page.locator('label[for="file-results-toggle"]').click();
  await page.locator('.mcp-close-button').first().click();
  await page.locator('#chat textarea').fill('');
  const nextLookup = () =>
    page.evaluate(text => {
      const turn = document.createElement('div');
      turn.dataset.chatTurnAnchor = 'true';
      turn.innerHTML = '<div><div role="group">Search tools</div><div><pre></pre></div></div>';
      turn.querySelector('pre').textContent = text;
      document.querySelector('main').append(turn);
    }, call);
  await nextLookup();
  await page.waitForFunction(() => window.sent.length === 2);
  const attachment = await page.locator('#chat input[type=file]').evaluate(async field => {
    const file = field.files[0];
    return { name: file.name, body: await file.text() };
  });
  assert.match(attachment.body, /<function_result call_id="42">/);
  assert.ok((await page.evaluate(() => window.sent[1][1])).includes(attachment.name));
  await page.locator('#chat textarea').fill('');
  const upload = page.locator('#chat input[type=file]');
  await upload.setInputFiles({ name: 'private.txt', mimeType: 'text/plain', buffer: Buffer.from('draft') });
  await nextLookup();
  await page.locator('#chat #mcp-input-chips-host .chip').first().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.sent.length), 2);
  assert.equal(await upload.evaluate(field => field.files[0].name), 'private.txt');
  await page.evaluate(() => {
    history.pushState({}, '', '/chat/agent/another');
    document.querySelector('#reply').replaceChildren();
  });
  await page.locator('#chat .mcp-main-button').click();
  assert.equal(await page.locator('#autonomous-toggle').isChecked(), false);
});
