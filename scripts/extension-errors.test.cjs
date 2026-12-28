// pnpm exec playwright install chromium && pnpm build && node --test scripts/extension-errors.test.cjs
// What Chrome would list under chrome://extensions > Errors for the content script.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { launchWithSiteAccess } = require('./venice-fixture.cjs');

test('expected notices stay out of the error log and real errors appear once', async t => {
  const context = await launchWithSiteAccess(t, () => '');
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const logged = [];
  cdp.on('Runtime.consoleAPICalled', e => {
    if (['error', 'warning'].includes(e.type)) logged.push(e.args.map(a => a.value ?? a.description).join(' '));
  });
  cdp.on('Runtime.exceptionThrown', e =>
    logged.push('Uncaught ' + (e.exceptionDetails.exception?.description ?? e.exceptionDetails.text)),
  );
  await cdp.send('Runtime.enable');
  await page.goto('https://venice.ai/chat/agent/demo');
  await page.locator('#chat .mcp-main-button').waitFor();
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const inContentScript = message =>
    worker.evaluate(
      async ([url, message]) => {
        const tab = (await chrome.tabs.query({})).find(t => t.url === url);
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          args: [message],
          func: message => {
            setTimeout(() => {
              throw new Error(message);
            });
          },
        });
      },
      [page.url(), message],
    );

  // The helper is out of reach here, so the connection has already failed at least once.
  await page.waitForTimeout(3000);
  await page.evaluate(async () => {
    window.loops = 0;
    window.addEventListener('error', e => (window.loops += e.message.startsWith('ResizeObserver loop')));
    const box = document.body.appendChild(document.createElement('div'));
    new ResizeObserver(() => {
      if (box.offsetWidth < 300) box.style.width = box.offsetWidth + 20 + 'px';
    }).observe(box);
    box.style.width = '100px';
    await new Promise(resolve => setTimeout(resolve, 1000));
  });
  assert.ok(await page.evaluate(() => window.loops), 'the page caused the notice');
  assert.deepEqual(logged, []);

  await inContentScript('A real problem');
  await page.waitForTimeout(500);
  const reports = logged.filter(line => line.includes('[GlobalErrorHandler]'));
  assert.equal(reports.length, 1, logged.join('\n'));
  assert.match(reports[0], /A real problem/);
  assert.doesNotMatch(reports[0], /\[object Object\]/);

  // An old tab after the extension was reloaded.
  logged.length = 0;
  await inContentScript('Extension context invalidated.');
  await page.waitForTimeout(500);
  assert.deepEqual(logged, []);
});
