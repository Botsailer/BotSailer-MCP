import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { createActivity } from './activity.mjs';
import { createApprovals } from './approvals.mjs';
import { ProjectWorkspace } from './tools/workspace-files.mjs';
import { createLocalMcpServer } from './local-mcp-server.mjs';

test('Activity keeps complete payloads paired across overlapping calls and clears pending results', () => {
  const messages = [];
  const activity = createActivity(message => messages.push(message));
  const args = { command: 'echo first\n' + 'x'.repeat(4000) };
  const finish = activity.recordActivity('run_terminal', args);
  activity.select(1);
  assert.deepEqual(JSON.parse(messages.at(-1).request), { name: 'run_terminal', arguments: args });
  const later = activity.recordActivity('view_media', { path: 'image.png' });
  const result = {
    isError: true,
    content: [
      { type: 'text', text: 'error\nline two' },
      { type: 'image', data: 'abc' },
    ],
  };
  finish(result);
  assert.deepEqual(JSON.parse(messages.at(-1).response), result);
  assert.equal(messages.at(-1).output, result.content[0].text);
  activity.clear();
  later(result);
  activity.select(1);
  assert.equal(messages.at(-1).type, 'cleared');
});

test(
  'Autonomous file scope is per approved call and resets when disabled',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async t => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'botsailer-test-'));
    const root = path.join(base, 'project');
    fs.mkdirSync(root);
    const project = new ProjectWorkspace(root, path.join(base, 'recovery'));
    const approvals = createApprovals();
    const origin = 'chrome-extension://' + 'a'.repeat(32);
    const headers = { origin };
    const history = [];
    const server = createLocalMcpServer(project, approvals.request, {
      allowsAnyPath: approvals.allowsAnyPath,
      onActivity: (name, args) => response => history.push({ name, args, response }),
    });
    const client = new Client({ name: 'test', version: '1' });
    t.after(async () => {
      await client.close();
      server.stop();
      fs.rmSync(base, { recursive: true, force: true });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = new URL('http://127.0.0.1:' + server.address().port + '/sse');
    await client.connect(
      new SSEClientTransport(url, {
        requestInit: { headers },
        eventSourceInit: { fetch: (url, opts) => fetch(url, { ...opts, headers: { ...opts.headers, ...headers } }) },
      }),
    );
    const auto = { 'botsailer.app/automation': crypto.randomUUID() };
    const call = (name, args, meta = auto) => client.callTool({ name, arguments: args, _meta: meta });
    const target = path.join(base, 'outside', 'new.txt');
    approvals.setSwitch('everything', true);
    approvals.setSwitch('anypath', true);
    assert.equal(approvals.switches.anypath, false);
    approvals.setSwitch('autonomous', true);
    assert.equal((await call('read_file', { path: target })).isError, true);
    approvals.setSwitch('anypath', true);
    assert.equal(approvals.allowsAnyPath('other', true), false);
    const created = await call('create_file', { path: target, content: 'sample' });
    assert.equal(created.isError, false, created.content[0].text);
    assert.equal(fs.readFileSync(target, 'utf8'), 'sample');
    assert.equal((await call('read_file', { path: target }, {})).isError, true);
    assert.equal((await call('read_file', { path: target })).isError, false);
    const listing = await call('search_files', { path: path.dirname(target) });
    assert.match(listing.content[0].text, /new[.]txt/);
    assert.throws(() => project.resolveProjectPath(target));
    assert.throws(() => project.withDriveAccess().resolveProjectPath('..\\outside\\new.txt'));
    assert.throws(() => project.withDriveAccess().resolveProjectPath(target + ':stream'));
    const undo = { recovery_ids: [created._meta['botsailer.app/files'].changes[0].recovery_id] };
    assert.equal((await call('undo_changes', undo, {})).isError, true);
    assert.equal((await call('undo_changes', undo)).isError, false);
    assert.equal(fs.existsSync(target), false);
    assert.equal(history.length, 7);
    assert.deepEqual(history[1].response, created);
    approvals.setSwitch('autonomous', false);
    assert.equal(approvals.switches.anypath, false);
  },
);
