// Moves the real mouse for a few seconds, but only inside a small sample app it opens itself.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runScreenTool } from '../../tools/screen.mjs';
import { WindowProcess } from '../../window-process.mjs';
import { startScript } from './helpers.mjs';

test('sees and controls an app', { timeout: 60000, skip: process.platform !== 'win32' }, async t => {
  const title = 'BotSailer sample ' + randomUUID().slice(0, 8);
  const screen = new WindowProcess({ hidden: true });
  t.after(() => screen.close());
  const { first } = await startScript(t, 'sample-app.ps1', ['-Title', title]);
  const [, x, y] = first.split(' ').map(Number);
  const signal = new AbortController().signal;
  const run = (name, args = {}, abort = signal) => runScreenTool(screen, name, args, abort, 20000);
  const text = async (...args) => (await run(...args)).content[0].text;
  const control = async (actions, screenshot = false) => {
    const result = await run('control_computer', { actions, screenshot });
    assert.ok(!result.isError, result.content[0].text);
    return result;
  };
  const read = () => text('read_window', { window: title });

  assert.ok((await text('list_windows')).includes(title));
  const listed = await read();
  const button = /(e\d+) button "Press me"/.exec(listed)?.[1];
  const note = /(e\d+) (?:edit|document) "Note"/.exec(listed)?.[1];
  assert.ok(button && note, listed);
  assert.match(listed, /text "Pressed 0"/);
  assert.match(await text('read_window', { window: title, query: 'press me' }), /\ne1 button "Press me"$/);
  await read();

  await control([{ action: 'click', element: button }]);
  assert.match(await read(), /Pressed 1/);

  const shot = await run('take_screenshot', { window: title });
  assert.equal(shot.content[1].mimeType, 'image/jpeg');
  const bytes = Buffer.from(shot.content[1].data, 'base64');
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  if (process.env.PICTURES) fs.writeFileSync(path.join(process.env.PICTURES, 'sample.jpg'), bytes);
  const after = await control([{ action: 'click', x, y }], true);
  assert.equal(after.content[1].type, 'image', 'Returns what it looks like now');
  assert.match(await read(), /Pressed 2/, after.content[0].text);

  // The position still fits after zooming in.
  await run('take_screenshot', { window: title });
  await run('take_screenshot', { zoom: { x: x - 50, y: y - 20, width: 100, height: 40 } });
  await control([{ action: 'click', x: 50, y: 20 }]);
  assert.match(await read(), /Pressed 3/);

  const typed = 'Grüße, "quotes" & 日本 ✓\nsecond line';
  await control([
    { action: 'click', element: /(e\d+) (?:edit|document) "Note"/.exec(await read())[1] },
    { action: 'type', text: 'wrong' },
    { action: 'press', keys: 'ctrl+home ctrl+shift+end' },
    { action: 'type', text: typed },
  ]);
  assert.match(await read(), /"Note" = "Grüße, "quotes" & 日本 ✓ +second line"/);

  const outside = await run('control_computer', { actions: [{ action: 'click', x: 5000, y: 5 }], screenshot: false });
  assert.equal(outside.isError, true);
  assert.match(outside.content[0].text, /Step 1 of 1 \(click\) failed: 5000, 5 is outside/);
  await assert.rejects(run('control_computer', { actions: [{ action: 'click' }] }), /Nothing was done.*needs x and y/);
  await assert.rejects(run('take_screenshot', { window: 'no such window ' + title }), /No open window matches/);

  const stop = new AbortController();
  const started = Date.now();
  const waiting = run(
    'control_computer',
    { actions: [{ action: 'wait', seconds: 9 }], screenshot: false },
    stop.signal,
  );
  setTimeout(() => stop.abort(), 200);
  assert.match((await waiting).content[0].text, /Stopped by the user/);
  assert.ok(Date.now() - started < 3000);
});
