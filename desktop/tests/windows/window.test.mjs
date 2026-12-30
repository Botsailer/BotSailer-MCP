// Opens the real window. Run "node desktop/build-window.mjs" first.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { startScript } from './helpers.mjs';

const port = 3917;
const connect = async letter => {
  const client = new Client({ name: 'window test', version: '1' });
  const headers = { Origin: 'chrome-extension://' + letter.repeat(32) };
  await client.connect(new SSEClientTransport(new URL(`http://127.0.0.1:${port}/sse`), { requestInit: { headers } }));
  return client;
};

test(
  'the window approves, declines and pre-approves',
  { timeout: 60000, skip: process.platform !== 'win32' },
  async t => {
    const temp = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-window-'));
    const project = path.join(temp, 'My App');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'readme.txt'), 'hello');
    const releases = http.createServer((_req, res) => res.end(JSON.stringify({ tag_name: 'v99.0.0', assets: [] })));
    releases.listen(0, '127.0.0.1');
    await once(releases, 'listening');
    t.after(() => releases.close());
    const launcher = spawn(
      process.execPath,
      [path.resolve(import.meta.dirname, '../../windows-launcher.mjs'), project],
      {
        env: {
          ...process.env,
          LOCALAPPDATA: temp,
          BOTSAILER_PORT: String(port),
          BOTSAILER_RELEASES: `http://127.0.0.1:${releases.address().port}`,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
        windowsHide: true,
      },
    );
    t.after(async () => {
      launcher.kill();
      if (launcher.exitCode === null && launcher.signalCode === null) await once(launcher, 'exit');
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const { ask } = await startScript(t, 'drive-window.ps1', ['-LauncherId', String(launcher.pid)]);
    const picture = async name => {
      if (process.env.PICTURES)
        assert.equal(await ask('picture|' + path.join(process.env.PICTURES, name + '.png')), 'ok');
    };
    // Before the first connection the window explains how to add the extension. Afterwards it shows the activity.
    await delay(500);
    const start = await ask('texts|');
    assert.match(start, /Add BotSailer to your browser.*Load unpacked.*Copy folder/);
    assert.match(start, /Version 99\.0\.0 is ready.*Ctrl\+Alt\+Backspace|Update and restart/);
    await picture('0-setup');
    const client = await connect('a');
    await delay(300);
    assert.doesNotMatch(await ask('texts|'), /Load unpacked/);
    t.after(() => client.close());
    const automation = randomUUID();
    const call = (name, args, autonomous = false, from = client) =>
      from.callTool({
        name,
        arguments: args,
        ...(autonomous && { _meta: { 'botsailer.app/automation': automation } }),
      });
    // Clicks right after a request appears are ignored on purpose.
    const answer = async button => {
      await delay(700);
      assert.equal(await ask('press|' + button), 'ok');
    };
    const switches = async () => {
      const states = [];
      for (const name of ['Autonomous chats', 'All chats', 'See the screen', 'Use the mouse and keyboard'])
        states.push(await ask('state|' + name));
      return states.join(' ');
    };

    assert.equal(await switches(), 'Off Off Off Off');
    await picture('1-ready');

    let running = call('run_terminal', { command: 'Write-Output "one"\nWrite-Output "two"' });
    await delay(400);
    assert.match(await ask('texts|'), /Run a terminal command\?.*can change anything on this PC/);
    await picture('2-request');
    await answer('Decline');
    assert.equal((await running).isError, true);

    // On a small screen the request covers the switches, so the command stays readable.
    assert.equal(await ask('height|650'), 'ok');
    await delay(500);
    running = call('run_terminal', { command: 'Write-Output "one"\nWrite-Output "two"' });
    await delay(400);
    const small = await ask('texts|');
    assert.match(small, /Run a terminal command\?/);
    assert.doesNotMatch(small, /All chats \|/);
    await picture('4-small');
    await answer('Decline');
    await running;
    assert.equal(await ask('height|880'), 'ok');

    running = call('read_file', { path: 'readme.txt' });
    await answer('Allow');
    assert.equal((await running).content[0].text, 'hello');
    assert.equal(await switches(), 'Off Off Off Off', 'Allow is for one call only');

    // The point of the switch: no request appears at all.
    assert.equal(await ask('toggle|Autonomous chats'), 'ok');
    assert.equal((await call('read_file', { path: 'readme.txt' }, true)).content[0].text, 'hello');
    running = call('read_file', { path: 'readme.txt' });
    await answer('Decline');
    assert.equal((await running).isError, true, 'Other chats still ask');

    // The screen needs its own switch, even in an approved chat.
    running = call('list_windows', {}, true);
    await answer('Always, screen');
    assert.match((await running).content[0].text, /Front to back|No open windows/);
    assert.equal(await switches(), 'On Off On Off');
    assert.ok(!(await call('list_windows', {}, true)).isError);
    await picture('3-switches');

    // Switches belong to one browser extension.
    const stranger = await connect('b');
    t.after(() => stranger.close());
    running = call('read_file', { path: 'readme.txt' }, true, stranger);
    await delay(300);
    assert.match(await ask('texts|'), /different browser extension/);
    await answer('Decline');
    assert.equal((await running).isError, true);

    // Turning a switch on answers the request that is waiting. "Turn all off" declines it.
    running = call('read_file', { path: 'readme.txt' });
    await delay(300);
    // On a small screen the request covers the switches.
    if (/All chats \|/.test(await ask('texts|'))) assert.equal(await ask('toggle|All chats'), 'ok');
    else await answer('Always, all chats');
    assert.equal((await running).content[0].text, 'hello');
    assert.equal(await ask('press|Turn all off'), 'ok');
    await delay(200);
    assert.equal(await switches(), 'Off Off Off Off');
  },
);
