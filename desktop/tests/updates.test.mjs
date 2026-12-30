import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { listExtensionFiles, syncFolder } from '../bundled-extension.mjs';
import { findUpdate, installUpdate, isNewer, removeOldVersion } from '../updates.mjs';

const tempFolder = t => {
  const folder = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-update-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
};

test('compares versions as numbers', () => {
  assert.ok(isNewer('1.10.0', '1.9.9'));
  assert.ok(isNewer('2.0.0', '1.9.9'));
  assert.ok(!isNewer('1.0.0', '1.0.0'));
  assert.ok(!isNewer('1.0.9', '1.1.0'));
});

test('finds, checks and installs a release', async t => {
  const program = Buffer.from('new program');
  let sums = createHash('sha256').update(program).digest('hex') + '  BotSailer.exe\n';
  let tag = 'v1.2.0';
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/none') return res.writeHead(404).end('{}');
    if (req.url === '/broken') return res.writeHead(500).end();
    if (req.url === '/exe') return res.end(program);
    if (req.url === '/sums') return res.end(sums);
    const assets = [
      { name: 'BotSailer.exe', browser_download_url: base + '/exe' },
      { name: 'SHA256SUMS.txt', browser_download_url: base + '/sums' },
    ];
    res.end(JSON.stringify({ tag_name: tag, assets }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = name => `http://127.0.0.1:${server.address().port}/${name}`;

  assert.equal(await findUpdate({ url: url('none'), current: '1.0.0' }), undefined, 'No release yet');
  await assert.rejects(findUpdate({ url: url('broken'), current: '1.0.0' }), /500/);
  assert.equal(await findUpdate({ url: url('latest'), current: '1.2.0' }), undefined);
  const update = await findUpdate({ url: url('latest'), current: '1.1.9' });
  assert.equal(update.version, '1.2.0');
  tag = 'nightly';
  assert.equal(await findUpdate({ url: url('latest'), current: '1.0.0' }), undefined);

  const folder = tempFolder(t);
  const exe = path.join(folder, 'BotSailer.exe');
  fs.writeFileSync(exe, 'old program');
  const good = sums;
  sums = '0'.repeat(64) + '  BotSailer.exe\n';
  await assert.rejects(installUpdate(update, exe), /does not match its checksum/);
  sums = good.replace('BotSailer.exe', 'Other.exe');
  await assert.rejects(installUpdate(update, exe), /no checksum/);
  assert.deepEqual(fs.readdirSync(folder), ['BotSailer.exe']);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old program', 'A bad download changes nothing');

  sums = good;
  const progress = [];
  await installUpdate(update, exe, percent => progress.push(percent));
  assert.equal(progress.at(-1), 100);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'new program');
  assert.equal(fs.readFileSync(exe + '.old', 'utf8'), 'old program');
  await removeOldVersion(exe);
  assert.deepEqual(fs.readdirSync(folder), ['BotSailer.exe']);
});

test('unpacks the extension and removes files of older versions', t => {
  const folder = path.join(tempFolder(t), 'Extension');
  const files = new Map([
    ['manifest.json', Buffer.from('{"version":"2"}')],
    ['content/index.js', Buffer.from('two')],
  ]);
  fs.mkdirSync(path.join(folder, 'content'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'content/old.js'), 'one');
  syncFolder(folder, files);
  assert.equal(fs.readFileSync(path.join(folder, 'content/index.js'), 'utf8'), 'two');
  assert.ok(!fs.existsSync(path.join(folder, 'content/old.js')));
  const before = fs.statSync(path.join(folder, 'content/index.js')).mtimeMs;
  syncFolder(folder, files);
  assert.equal(fs.statSync(path.join(folder, 'content/index.js')).mtimeMs, before, 'Unchanged files stay untouched');
});

test('refuses to bundle a missing, outdated or Firefox build', t => {
  const dist = tempFolder(t);
  const write = manifest => fs.writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => listExtensionFiles(dist, '1.0.0'), /pnpm build/);
  write({ version: '1.0.0', background: { scripts: ['background.js'] } });
  assert.throws(() => listExtensionFiles(dist, '1.0.0'), /Firefox/);
  write({ version: '0.9.0', background: { service_worker: 'background.js' } });
  assert.throws(() => listExtensionFiles(dist, '1.0.0'), /0\.9\.0/);
  write({ version: '1.0.0', background: { service_worker: 'background.js' } });
  fs.mkdirSync(path.join(dist, 'content'));
  fs.writeFileSync(path.join(dist, 'content/a.js'), '');
  assert.deepEqual(
    listExtensionFiles(dist, '1.0.0')
      .map(([name]) => name)
      .sort(),
    ['content/a.js', 'manifest.json'],
  );
});
