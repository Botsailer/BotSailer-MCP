// pnpm exec playwright install chromium && pnpm build && node --test scripts/venice-react.test.cjs
// Venice is a React app. Folding a message must leave React's own nodes in place, or the next update
// fails with "Failed to execute 'removeChild' on 'Node'" and Venice shows its "Whoops" page.
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { build } = require('esbuild');
const { launchWithSiteAccess } = require('./venice-fixture.cjs');

const app = `
  import { createElement as h } from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  const box = document.createElement('div');
  box.id = 'app';
  document.querySelector('#chat').before(box);
  window.failures = [];
  const root = createRoot(box, { onUncaughtError: error => window.failures.push(String(error)) });
  // "parts" are the paragraphs of the message. A new key makes React remove the old paragraph.
  const Message = ({ agent, parts, text }) => {
    const prose = h('div', { className: 'prose', id: 'message' }, text ?? parts.map(([key, value]) => h('p', { key }, value)));
    return agent
      ? h('div', { 'data-chat-turn-anchor': 'true' }, h('div', null, h('div', { role: 'group' }, prose)))
      : h('div', { className: 'chat-messages-content' }, h('div', { 'data-message-content': 'true' }, h('div', { 'data-testid': 'user-message' }, prose)));
  };
  window.show = props => flushSync(() => root.render(props && h(Message, props)));
`;

const result = text => `<function_result call_id="7">\n${text}\n</function_result>`;

test('folded messages survive React updates', async t => {
  const bundle = await build({
    stdin: { contents: app, resolveDir: resolve(__dirname, '..') },
    bundle: true,
    write: false,
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const context = await launchWithSiteAccess(t, () => '');

  for (const kind of ['agent', 'classic']) {
    await t.test(kind, async t => {
      const page = await context.newPage();
      t.after(() => page.close());
      page.setDefaultTimeout(15000);
      await page.goto(`https://venice.ai/chat/${kind}/demo`);
      await page.locator('#chat .mcp-main-button').waitFor();
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const show = props => page.evaluate(props => window.show(props), props && { agent: kind === 'agent', ...props });
      const ok = async () => assert.deepEqual(await page.evaluate(() => window.failures), []);
      const card = page.locator('#message .function-block');
      const visibleText = () => page.locator('#message').innerText();

      await show({ parts: [['a', 'My question\n\n---\n[BotSailer tools]\n<system>secret rules</system>']] });
      await card.waitFor();
      assert.match(await visibleText(), /My question/);
      assert.doesNotMatch(await visibleText(), /secret rules/);

      // React replaces the paragraph, as when Venice finishes formatting a message.
      await show({ parts: [['b', result('first answer')]] });
      await ok();
      await page.locator('#message .function-result-container').waitFor();
      assert.equal(await card.count(), 1);
      assert.doesNotMatch(await visibleText(), /My question|first answer/);
      await card.locator('.function-name').click();
      await page.waitForFunction(() => document.querySelector('#message').innerText.includes('first answer'));

      // The same element is reused for an ordinary message of another chat.
      await show({ parts: [['c', 'Just a normal message']] });
      await ok();
      await page.waitForFunction(() => document.querySelector('#message').innerText.trim() === 'Just a normal message');
      assert.equal(await card.count(), 0);

      // Plain text without a paragraph: React writes it straight into the element.
      await show({ text: result('second answer') });
      await ok();
      await card.waitFor();
      assert.doesNotMatch(await visibleText(), /second answer/);
      await show({ text: 'Plain again' });
      await ok();
      await page.waitForFunction(() => document.querySelector('#message').innerText.trim() === 'Plain again');

      await show({ parts: [['d', result('third answer')]] });
      await card.waitFor();
      await show(null);
      await ok();
      assert.equal(await card.count(), 0);
    });
  }
});
