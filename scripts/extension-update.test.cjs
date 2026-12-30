// The extension notices a new release and new files in its own folder. Run "pnpm build" first.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { closeWelcomeTab } = require('./venice-fixture.cjs');

test('the extension checks its version', async t => {
  const ext = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-version-'));
  fs.cpSync(path.resolve(__dirname, '../dist'), ext, { recursive: true });
  const manifestFile = path.join(ext, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  t.after(async () => {
    await context.close();
    fs.rmSync(ext, { recursive: true, force: true });
  });
  let release = { status: 404, body: '{}' };
  await context.route('https://api.github.com/**', route =>
    route.fulfill({ ...release, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } }),
  );
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await closeWelcomeTab(context);
  // Browsers disable an extension that was loaded from a folder when it restarts without this.
  const extensions = await context.newPage();
  await extensions.goto('chrome://extensions');
  await extensions.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));

  const settingsUrl = new URL('/options/index.html', worker.url()).href;
  const settings = await context.newPage();
  settings.setDefaultTimeout(10000);
  await settings.goto(settingsUrl);
  const check = () => settings.getByRole('button', { name: 'Check for updates' }).click();

  await check();
  await settings.getByText(`Version ${manifest.version}, up to date`).waitFor();
  assert.equal(await settings.getByText('is available').count(), 0);

  release = { status: 200, body: JSON.stringify({ tag_name: 'v98.0.0' }) };
  await check();
  await settings.getByRole('heading', { name: 'BotSailer 98.0.0 is available' }).waitFor();
  if (process.env.PICTURES)
    await settings.screenshot({ fullPage: true, path: path.join(process.env.PICTURES, 'extension-update.png') });

  // The EXE replaced the files. The open settings page keeps the extension from restarting by itself.
  const tick = target => target.evaluate(() => chrome.alarms.create('telemetry', { when: Date.now() }));
  fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, version: '98.0.0' }));
  await tick(settings);
  await settings.getByRole('heading', { name: 'Restart to finish the update to 98.0.0' }).waitFor();
  assert.equal(await settings.evaluate(() => chrome.action.getBadgeText({})), 'new');

  // Once no page uses the extension, it restarts with the new files.
  await settings.goto('about:blank');
  await tick(worker);
  const id = new URL(worker.url()).host;
  const info = () => extensions.evaluate(id => chrome.developerPrivate.getExtensionInfo(id), id);
  let current = await info();
  for (let i = 0; i < 100 && (current.version !== '98.0.0' || current.state !== 'ENABLED'); i++) {
    await extensions.waitForTimeout(100);
    current = await info();
  }
  assert.deepEqual([current.version, current.state], ['98.0.0', 'ENABLED']);
  await settings.goto(settingsUrl);
  await settings.getByText('Version 98.0.0, up to date').waitFor();
});
