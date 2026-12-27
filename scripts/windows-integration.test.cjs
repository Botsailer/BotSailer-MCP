const { chromium } = require('playwright'),
  path = require('node:path'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  { spawn } = require('node:child_process'),
  { once } = require('events');
(async () => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'botsailer-check ')),
    ext = path.resolve('dist');
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'demo', scripts: { build: 'node -e "console.log(12345)"' } }),
  );
  const helper = spawn(path.resolve('build/BotSailer.exe'), [root], { windowsHide: true });
  let context;
  let answers = ['n', 'y', 'y', 'y', 'y'];
  let ready;
  const listening = new Promise(resolve => (ready = resolve));
  helper.stderr.pipe(process.stderr);
  let buf = '';
  helper.stdout.on('data', chunk => {
    buf += chunk;
    console.log(chunk.toString().trim());
    if (buf.includes('Ready at')) ready();
    if (buf.includes('Type Y and press Enter')) {
      helper.stdin.write((answers.shift() || 'n') + '\n');
      buf = '';
    }
  });
  try {
    await Promise.race([
      listening,
      new Promise((_, reject) => setTimeout(() => reject(Error('startup')), 5000).unref()),
    ]);
    context = await chromium.launchPersistentContext('', {
      executablePath: process.env.CHROMIUM_PATH,
      headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      channel: 'chromium',
      args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
    });
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 9000 }));
    const p = await context.newPage();
    await p.goto(new URL('/options/index.html#computer', worker.url()).href);
    await p.getByText('Connected. 18 actions', { exact: false }).first().waitFor({ timeout: 13000 });
    console.log('Extension discovered all 18 tools.');
    const call = async (toolName, args) =>
      p.evaluate(
        async payload =>
          await chrome.runtime.sendMessage({
            type: 'mcp:call-tool',
            origin: 'options',
            payload,
            timestamp: Date.now(),
            id: crypto.randomUUID(),
          }),
        { toolName, args, adapterName: 'VeniceAdapter' },
      );
    const blocked = await call('create_file', { path: 'blocked.txt', content: 'test' });
    assert.ok(blocked.payload.isError);
    assert.ok(!fs.existsSync(path.join(root, 'blocked.txt')));
    const read = await call('read_file', { path: 'package.json' });
    assert.match(read.payload.content[0].text, /demo/);
    fs.writeFileSync(path.join(root, 'check.tsx'), 'const test: string = 1;');
    const check = await call('check_types', { path: 'check.tsx' });
    console.log(check.payload);
    assert.match(check.payload.content[0].text, /TS2322/);
    assert.doesNotMatch(check.payload.content[0].text, /TS2318/);
    const web = await call('web_search', { query: 'test' });
    assert.match(JSON.stringify(web), /Click Allow/);
    const run = await call('run_command', { command: 'npm run build' });
    console.log(run.payload);
    assert.match(run.payload.content[0].text, /Exit code 0/);
    console.log('PASS: extension -> packaged app -> deny, read, npm run build -> results');
    await p.getByText('Open BotSailer.exe', { exact: true }).waitFor({ timeout: 4000 });
    const v = await context.newPage({ viewport: { width: 1920, height: 1080 } });
    v.setDefaultTimeout(20000);
    await v.route('https://venice.ai/**', route =>
      route.fulfill({
        contentType: 'text/html',
        body: '<body><main style="width:520px;margin:90px auto"><div data-chat-turn-anchor="true"><div><div role="group">Read package.json</div><div id="reply"></div></div></div><form><textarea name="prompt-textarea"></textarea><div data-testid="minds-chat-input-actions"><div><button type="submit" aria-label="Send message">Send</button></div></div></form></main></body>',
      }),
    );
    await v.goto('https://venice.ai/chat/agent/abCDefg');
    await v.locator('.mcp-main-button').waitFor();
    await v.locator('.mcp-main-button').click();
    await v.locator('label[for="auto-execute-toggle"]').click();
    await v.locator('.mcp-close-button').first().click();
    await v.evaluate(() => {
      document.querySelector('form').addEventListener('submit', e => {
        e.preventDefault();
        window.sent = document.querySelector('textarea').value;
      });
      const pre = document.createElement('pre');
      pre.textContent = [
        { type: 'function_call_start', name: 'tool_lookup', call_id: 11 },
        { type: 'parameter', key: 'query', value: '*' },
        { type: 'function_call_end', call_id: 11 },
        { type: 'function_call_start', name: 'read_file', call_id: 12 },
        { type: 'description', text: 'Read manifest' },
        { type: 'parameter', key: 'path', value: 'package.json' },
        { type: 'function_call_end', call_id: 12 },
      ]
        .map(l => JSON.stringify(l))
        .join('\n');
      document.getElementById('reply').append(pre);
    });
    await v.waitForFunction(() => window.sent);
    const out = await v.evaluate(() => window.sent);
    console.log(out.slice(-260));
    assert.match(out, /Computer connected/);
    assert.match(out, /- edit_file /);
    assert.match(out, /<function_result call_id="12">/);
    assert.match(out, /demo/);
    assert.equal(answers.length, 0);
    console.log('PASS simulated Venice request -> local file -> result sent to fixture');
  } finally {
    if (context) await context.close();
    helper.stdin.end();
    if (helper.exitCode == null) await once(helper, 'exit');
    fs.rmSync(root, { recursive: true, force: true });
  }
})();
