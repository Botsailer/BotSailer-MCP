// pnpm exec playwright install chromium && pnpm build && pnpm test:venice
const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  block,
  addTurn,
  sentCount,
  waitForSent,
  lastSent,
  openAutonomousChat,
  turnOnAutonomous,
  launchWithSiteAccess,
} = require('./venice-fixture.cjs');

test('Venice Autonomous agent loop', { concurrency: 4 }, async t => {
  const cases = [];
  cases.push(
    t.test('sends results when the site leaves an already sent file in its upload field', async t => {
      const page = await openAutonomousChat(await launchWithSiteAccess(t, () => ''));
      const upload = page.locator('#chat input[type=file]');
      const file = name => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(name) });
      await upload.setInputFiles(file('botsailer_instructions.md'));
      await page.locator('#chat textarea').fill('Improve my site');
      await page.locator('#chat button[type=submit]').click();
      await waitForSent(page, 1);
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await waitForSent(page, 2);
      // A file added since then is a draft. It must hold the reply until the user removes it.
      await upload.setInputFiles(file('private.txt'));
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await page.locator('#chat #mcp-input-chips-host .chip').first().waitFor();
      await page.waitForTimeout(1500);
      assert.equal(await sentCount(page), 2);
      await upload.setInputFiles([]);
      await waitForSent(page, 3);
    }),
  );

  cases.push(
    t.test('keeps working in a background tab with paused frames and slowed timers', async t => {
      const context = await launchWithSiteAccess(t, () => '');
      const page = await openAutonomousChat(context);
      // Automated Chromium never hides a page, so apply Chrome's background rules to the content script:
      // no animation frames, one-second timers, and one a minute for timers chained five deep.
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      await worker.evaluate(async url => {
        const tab = (await chrome.tabs.query({})).find(t => t.url === url);
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' });
            Object.defineProperty(document, 'hidden', { get: () => true });
            window.requestAnimationFrame = () => 0;
            const original = window.setTimeout.bind(window);
            const channel = new MessageChannel();
            let depth = 0;
            channel.port1.onmessage = () => (depth = 0);
            window.setTimeout = (fn, ms = 0) => {
              const own = depth + 1;
              return original(
                () => {
                  depth = own;
                  channel.port2.postMessage(0);
                  fn();
                },
                own > 5 ? 60000 : Math.max(ms, 1000),
              );
            };
            const interval = window.setInterval.bind(window);
            window.setInterval = (fn, ms) => interval(fn, Math.max(ms, 60000));
          },
        });
      }, page.url());
      const button = page.locator('#chat button[type=submit]');
      await button.evaluate(b => b.setAttribute('aria-label', 'Stop generating'));
      await addTurn(page, [block('tool_lookup', 1, { query: '*' }), block('browser_list_tabs', 2)].join('\n'));
      // Still answering for longer than five chained timers.
      await page.waitForTimeout(6000);
      assert.equal(await sentCount(page), 0);
      await button.evaluate(b => b.setAttribute('aria-label', 'Send'));
      await waitForSent(page, 1);
      assert.match(await lastSent(page), /call_id="1"[^]*call_id="2"/);
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await waitForSent(page, 2);
    }),
  );

  cases.push(
    t.test('closes the tabs it opened after reading them and returns to the message box', async t => {
      const context = await launchWithSiteAccess(t, url =>
        url.hostname === 'www.bing.com'
          ? '<ol id="b_results"><li class="b_algo"><h2><a href="https://example.net/">Found</a></h2></li></ol>'
          : `<title>${url.hostname}</title><p>Text of ${url.hostname}</p><button>Go</button>`,
      );
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      await worker.evaluate(() =>
        chrome.storage.local.set({
          'browser-bridge-settings': {
            browserToolsEnabled: true,
            browserControlEnabled: true,
            captureMode: 'article',
            domainDenylist: [],
          },
        }),
      );
      const own = await context.newPage();
      await own.goto('https://user.example/');
      const page = await openAutonomousChat(context);
      await page.bringToFront();
      const tabs = () =>
        worker.evaluate(async () =>
          (await chrome.tabs.query({})).map(t => ({
            id: t.id,
            host: (t.url || 'about:blank').split('/')[2],
            active: t.active,
          })),
        );
      const hosts = async () => (await tabs()).map(t => t.host);
      const activeHost = async () => (await tabs()).find(t => t.active).host;
      let turn = 0;
      const run = async (name, params) => {
        await addTurn(page, block(name, 1, params));
        await waitForSent(page, ++turn);
        return lastSent(page);
      };
      const open = async params => Number((await run('browser_open_tab', params)).match(/"tabId": (\d+)/)[1]);

      const search = await run('web_search', { query: 'botsailer' });
      assert.match(search, /https:\/\/example\.net\//);
      assert.doesNotMatch(search, /tabId/);
      assert.ok(!(await hosts()).includes('www.bing.com'));

      // Opens behind the chat and closes after the read.
      let id = await open({ url: 'https://one.example/' });
      assert.equal(await activeHost(), 'venice.ai');
      const read = await run('browser_read_tab', { tabId: id });
      assert.match(read, /Text of one\.example/);
      assert.match(read, /Tab: closed after reading/);
      assert.ok(!(await hosts()).includes('one.example'));

      // Opened in front on request: the chat comes back, with the cursor in the message box.
      id = await open({ url: 'https://two.example/', background: false });
      assert.equal(await activeHost(), 'two.example');
      assert.match(await run('browser_read_tab', { tabId: id, keep_open: true }), /Text of two\.example/);
      assert.equal(await activeHost(), 'two.example');
      await run('browser_read_tab', { tabId: id });
      assert.equal(await activeHost(), 'venice.ai');
      assert.ok(!(await hosts()).includes('two.example'));
      assert.equal(await page.evaluate(() => document.activeElement.name), 'prompt-textarea');

      // A tab the AI has used, a tab the user is looking at and the user's own tabs stay open.
      id = await open({ url: 'https://used.example/' });
      await run('browser_interact_tab', { tabId: id, action: 'click', selector: 'button' });
      await run('browser_read_tab', { tabId: id });
      id = await open({ url: 'https://watched.example/' });
      await worker.evaluate(id => chrome.tabs.update(id, { active: true }), id);
      await run('browser_read_tab', { tabId: id });
      await run('browser_read_tab', { tabId: (await tabs()).find(t => t.host === 'user.example').id });
      const left = await hosts();
      for (const host of ['used.example', 'watched.example', 'user.example']) assert.ok(left.includes(host), host);
      assert.equal(await activeHost(), 'watched.example');
    }),
  );

  cases.push(
    t.test('answers unavailable tools, waits out drafts and survives new chat URLs', async t => {
      const context = await launchWithSiteAccess(t, () => '');
      // The same first call in two new chats, which share a URL until the first message is sent.
      for (const id of ['first', 'second']) {
        const page = await openAutonomousChat(context, '/chat/agent');
        await addTurn(page, block('tool_lookup', 1, { query: '*' }));
        await page.locator('.exec-success').waitFor();
        await page.evaluate(id => history.pushState({}, '', '/chat/agent/' + id), id);
        await waitForSent(page, 1);
        assert.equal(await page.locator('#chat .mcp-main-button').innerText(), 'Autonomous');
        if (id === 'first') {
          await page.close();
          continue;
        }
        await addTurn(page, block('no_such_tool', 1));
        await waitForSent(page, 2);
        assert.match(await lastSent(page), /ERROR: The tool "no_such_tool" is not available/);

        await addTurn(page, block('tool_lookup', 1, { query: 'draft' }));
        await page.locator('#chat textarea').fill('Private draft');
        await page.locator('#chat #mcp-input-chips-host .chip').waitFor();
        await page.waitForTimeout(1500);
        assert.equal(await sentCount(page), 2);
        // Running the call again replaces the waiting result.
        await page.locator('.execute-button').last().click();
        await page.waitForTimeout(1500);
        await page.locator('#chat #mcp-input-chips-host .chip').first().waitFor();
        assert.equal(await page.locator('#chat #mcp-input-chips-host .chip').count(), 1);
        await page.locator('#chat textarea').fill('');
        await waitForSent(page, 3);
        assert.doesNotMatch(await lastSent(page), /Private draft/);
        await page.waitForTimeout(1500);
        assert.equal(await sentCount(page), 3);
      }
    }),
  );
  cases.push(
    t.test('sends after a file went out with the first message, before Autonomous was on', async t => {
      const context = await launchWithSiteAccess(t, () => '');
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.goto('https://venice.ai/chat/agent');
      await page.locator('#chat .mcp-main-button').waitFor();
      await page
        .locator('#chat input[type=file]')
        .setInputFiles({ name: 'botsailer_instructions.md', mimeType: 'text/markdown', buffer: Buffer.from('x') });
      await page.locator('#chat textarea').fill('Improve my site');
      await page.locator('#chat button[type=submit]').click();
      await page.evaluate(() => history.pushState({}, '', '/chat/agent/711P4IV'));
      await addTurn(page, 'Hello');
      await turnOnAutonomous(page);
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await waitForSent(page, 2);
      assert.equal(await page.locator('#chat input[type=file]').evaluate(el => el.files.length), 1);
    }),
  );

  cases.push(
    t.test('sends when Venice rebuilds the reply before, during or after a call', async t => {
      const page = await openAutonomousChat(await launchWithSiteAccess(t, () => ''));
      // Replace the last turn with a fresh copy that never held BotSailer's card.
      const rebuild = () =>
        page.evaluate(() => {
          const old = [...document.querySelectorAll('[data-chat-turn-anchor]')].at(-1);
          const copy = old.cloneNode(true);
          copy.querySelectorAll('.function-block').forEach(el => el.remove());
          copy.querySelectorAll('pre').forEach(el => {
            el.removeAttribute('style');
            el.removeAttribute('data-block-id');
          });
          old.replaceWith(copy);
        });
      let sent = 0;
      for (const wait of ['.function-block .execute-button', '.exec-success']) {
        await addTurn(page, block('tool_lookup', 1, { query: '*' }));
        await page.locator('[data-chat-turn-anchor]').last().locator(wait).first().waitFor();
        await rebuild();
        await waitForSent(page, ++sent);
        assert.match(await lastSent(page), /call_id="1"/);
      }
      // Rebuilt while the result already waits behind a draft.
      await page.evaluate(() => (document.querySelector('#chat textarea').value = ''));
      await addTurn(page, block('tool_lookup', 1, { query: 'draft' }));
      await page.locator('#chat textarea').fill('Private draft');
      await page.locator('#chat #mcp-input-chips-host .chip').waitFor();
      await rebuild();
      await page.locator('#botsailer-work-summary .delivery', { hasText: 'draft' }).waitFor();
      await page.locator('#chat textarea').fill('');
      await waitForSent(page, ++sent);
      await page.waitForTimeout(2000);
      assert.equal(await sentCount(page), sent);
    }),
  );

  cases.push(
    t.test('retries ignored clicks, skips calls that never start and offers Send now', async t => {
      const page = await openAutonomousChat(await launchWithSiteAccess(t, () => ''));
      await page.evaluate(() => (window.ignoreSends = 1));
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await waitForSent(page, 1);
      await page.waitForTimeout(1500);
      assert.equal(await sentCount(page), 1);

      // An empty placeholder after the reply does not mean the chat moved on.
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await page.evaluate(() => {
        const empty = document.createElement('div');
        empty.dataset.chatTurnAnchor = 'true';
        [...document.querySelectorAll('[data-chat-turn-anchor]')].at(-1).after(empty);
      });
      await waitForSent(page, 2);
      await page.evaluate(() => [...document.querySelectorAll('[data-chat-turn-anchor]')].at(-1).remove());

      // A card nobody will run must not hold back the finished one forever.
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await page.evaluate(() => {
        const idle = document.createElement('div');
        idle.className = 'function-results-panel';
        idle.dataset.callId = '9';
        [...document.querySelectorAll('[data-chat-turn-anchor]')].at(-1).append(idle);
      });
      await page.waitForFunction(() => window.sent.length === 3, undefined, { timeout: 20000 });

      // The user can send the result along with a draft.
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await page.locator('#chat textarea').fill('My note');
      await page.locator('#botsailer-work-summary .send-now').click();
      await waitForSent(page, 4);
      assert.match(await lastSent(page), /^My note[^]*call_id="1"/);
      await page.waitForTimeout(1500);
      assert.equal(await sentCount(page), 4);
    }),
  );
  cases.push(
    t.test('works in a new Classic chat', async t => {
      const page = await openAutonomousChat(await launchWithSiteAccess(t, () => ''), '/chat/classic');
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await waitForSent(page, 1);
      await page.evaluate(() => history.pushState({}, '', '/chat/classic/abCDefg'));
      await addTurn(page, block('tool_lookup', 1, { query: '*' }));
      await waitForSent(page, 2);
    }),
  );
  cases.push(
    t.test('sends every result of a reply together, also for late calls and repeated IDs', async t => {
      const page = await openAutonomousChat(await launchWithSiteAccess(t, () => ''));
      const count = async () => (await lastSent(page)).match(/<function_result /g).length;
      const button = page.locator('#chat button[type=submit]');
      const lookup = (id, query) => block('tool_lookup', id, { query });
      let sent = 0;
      // The second call appears just after the site stops answering.
      for (const id of [1, 2]) {
        await button.evaluate(b => b.setAttribute('aria-label', 'Stop generating'));
        await addTurn(page, lookup(1, '*'));
        await page.locator('.exec-success').last().waitFor();
        await page.waitForTimeout(1500);
        await page.evaluate(
          text => {
            document.querySelector('#chat button[type=submit]').setAttribute('aria-label', 'Send');
            setTimeout(() => {
              const pre = document.createElement('pre');
              pre.textContent = text;
              [...document.querySelectorAll('[data-chat-turn-anchor]')]
                .at(-1)
                .firstElementChild.lastElementChild.append(pre);
            }, 300);
          },
          lookup(id, 'tab'),
        );
        await waitForSent(page, ++sent);
        assert.equal(await count(), 2);
      }
      await page.locator('#chat .mcp-main-button').click();
      await page.locator('label[for="file-results-toggle"]').click();
      await page.locator('.mcp-close-button').first().click();
      await addTurn(page, [lookup(1, '*'), lookup(1, 'tab')].join('\n'));
      await waitForSent(page, ++sent);
      assert.match(await lastSent(page), /^Continue with the 2 tool results attached in BotSailer-\d+\.txt\.$/);
      const file = await page.locator('#chat input[type=file]').evaluate(el => el.files[0].text());
      assert.equal(file.match(/<function_result /g).length, 2);

      // Another result arrives while the first one already sits in the message box.
      const add = text =>
        page.evaluate(text => {
          const pre = document.createElement('pre');
          pre.textContent = text;
          [...document.querySelectorAll('[data-chat-turn-anchor]')]
            .at(-1)
            .firstElementChild.lastElementChild.append(pre);
        }, text);
      for (const asFile of [true, false]) {
        await button.evaluate(b => (b.disabled = true));
        await addTurn(page, lookup(1, '*'));
        await page.waitForFunction(() => document.querySelector('#chat textarea').value);
        await add(lookup(2, 'tab'));
        await page.waitForFunction(
          asFile => document.querySelector('#chat textarea').value.includes(asFile ? '2 tool results' : 'call_id="2"'),
          asFile,
        );
        assert.equal(await sentCount(page), sent);
        if (asFile) assert.equal(await page.locator('#files button').count(), 1);
        await button.evaluate(b => (b.disabled = false));
        await waitForSent(page, ++sent);
        if (asFile) {
          await page.locator('#chat .mcp-main-button').click();
          await page.locator('label[for="file-results-toggle"]').click();
          await page.locator('.mcp-close-button').first().click();
        } else assert.equal(await count(), 2);
      }
    }),
  );
  await Promise.all(cases);
});
