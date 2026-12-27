import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { ProjectWorkspace } from '../tools/workspace-files.mjs';
import { createLocalMcpServer } from '../local-mcp-server.mjs';

const origin = 'chrome-extension://' + 'a'.repeat(32);
async function startTestSession(t) {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-test-'));
  const root = path.join(temp, 'Sample project');
  fs.mkdirSync(root);
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'example',
      version: '1.0.0',
      scripts: { build: 'node build.cjs', test: 'node -v' },
    }),
  );
  fs.writeFileSync(path.join(root, 'build.cjs'), "setTimeout(() => console.log('Build passed'), 4200)");
  fs.writeFileSync(
    path.join(root, 'math.test.js'),
    "import {expect,test} from 'bun:test';test('sum',()=>expect(1+1).toBe(2))",
  );
  const requests = [];
  const recovery = path.join(temp, 'Recovery');
  const project = new ProjectWorkspace(root, recovery);
  const server = createLocalMcpServer(project, async (name, args) => {
    requests.push(name);
    return args.path !== 'denied.txt';
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = new URL('http://127.0.0.1:' + server.address().port + '/sse');
  const client = new Client({ name: 'fixture', version: '1' });
  t.after(async () => {
    await client.close();
    server.stop();
    fs.rmSync(temp, { recursive: true, force: true });
  });
  await client.connect(new SSEClientTransport(url, { requestInit: { headers: { Origin: origin } } }));
  async function call(name, args, failed = false) {
    const response = await client.callTool({ name, arguments: args });
    const output = response.content[0].text;
    assert.equal(!!response.isError, failed, output);
    return output;
  }
  return { call, requests, root, temp, client, recovery, url };
}

test('MCP file tools, approval, recovery and no overwrites', async t => {
  const { client, call, root, recovery } = await startTestSession(t);
  const names = (await client.listTools()).tools.map(t => t.name);
  assert.equal(names.length, new Set(names).size);
  assert.ok(names.includes('edit_file'));
  await call('create_file', { path: 'denied.txt', content: 'no' }, true);
  assert.equal(fs.existsSync(path.join(root, 'denied.txt')), false);
  await call('create_file', { path: 'hello.txt', content: 'first\r\nsecond' });
  await call('create_file', { path: 'hello.txt', content: 'duplicate' }, true);
  assert.match(await call('list_files', {}), /hello.txt/);
  await call('edit_file', { path: 'hello.txt', old_text: 's', new_text: 'ambiguous' }, true);
  await call('edit_file', { path: 'hello.txt', old_text: 'first\nsecond', new_text: 'hello\nworld' });
  await call('move_file', { path: 'hello.txt', destination: 'package.json' }, true);
  await call('move_file', { path: 'hello.txt', destination: 'new.txt' });
  assert.equal(await call('read_file', { path: 'new.txt' }), 'hello\r\nworld');
  const removed = await call('delete_file', { path: 'new.txt' });
  assert.equal(fs.existsSync(path.join(root, 'new.txt')), false);
  assert.equal(fs.readFileSync(path.join(recovery, removed.split(' ').at(-1), 'original'), 'utf8'), 'hello\r\nworld');
});

test('rejects web pages, missing origins, traversal, links, shell fragments and directory deletion', async t => {
  const { call, root, temp, requests, url } = await startTestSession(t);
  for (const headers of [{}, { Origin: 'https://venice.ai' }, { Origin: origin + '.example' }])
    assert.equal((await fetch(url, { headers })).status, 403);
  await call('run_command', { command: 'npm test && echo extra' }, true);
  assert.deepEqual(requests, []);
  fs.mkdirSync(path.join(temp, 'outside'));
  fs.symlinkSync(path.join(temp, 'outside'), path.join(root, 'link'), 'junction');
  for (const input of ['../outside/file', 'link/file', 'file:stream', 'CON', path.join(temp, 'escape')])
    await call('create_file', { path: input, content: 'test' }, true);
  assert.deepEqual(fs.readdirSync(path.join(temp, 'outside')), []);
  await call('delete_file', { path: '.' }, true);
  assert.ok(fs.existsSync(root));
});

test(
  'runs installed project tools and returns a job ID for slow builds',
  { skip: process.platform !== 'win32' },
  async t => {
    const { call } = await startTestSession(t);
    for (const command of ['npm install', 'npm test', 'bun test', 'npm run build']) {
      let response = await call('run_command', { command });
      const job_id = response.match(/job_id ([\w-]+)/)?.[1];
      if (command === 'npm run build') assert.ok(job_id);
      for (let i = 0; i < 40 && response.startsWith('Running.'); i++) {
        await delay(500);
        response = await call('command_status', { job_id });
      }
      assert.match(response, /^Exit code 0/, response);
      if (command === 'npm run build') assert.match(response, /Build passed/);
    }
  },
);

test('numbered reads, multi-file preview, failed plans, inserts, replacements and recovery', async t => {
  const { call, root } = await startTestSession(t);
  const a = 'src/ui/a.ts',
    b = 'src/ui/b.ts';
  await call('create_directory', { path: 'src/ui' });
  for (const path of [a, b]) await call('create_file', { path, content: 'A\r\nB\r\nB\r\n' });
  assert.equal(await call('read_file', { path: a, start_line: 2, end_line: 3, numbered: true }), '2 | B\n3 | B');
  const edits = [
    { path: a, old_text: 'B', replace_all: true, new_text: 'C' },
    { path: a, start_line: 2, insert_before: true, new_text: 'X' },
    { path: b, start_line: 1, end_line: 2, new_text: 'Y' },
  ];
  assert.match(await call('edit_file', { edits, preview: true }), /\+ X/);
  await call('edit_file', { edits: [...edits, { path: b, old_text: 'missing', new_text: '' }] }, true);
  assert.equal(await call('read_file', { path: a }), 'A\r\nB\r\nB\r\n');
  const ids = await call('edit_file', { edits });
  assert.equal(await call('read_file', { path: a }), 'A\r\nX\r\nC\r\nC\r\n');
  assert.equal(await call('read_file', { path: b }), 'Y\r\nB\r\n');
  assert.match(await call('search_files', { glob: '**/*.ts', query: '^c$', regex: true }), /src\/ui\/a.ts:3: C/);
  await call('restore_file', { recovery_id: ids.split('\n')[0].split(' ').at(-1) });
  assert.equal(await call('read_file', { path: a }), 'A\r\nB\r\nB\r\n');
  const id = (await call('delete_file', { path: b })).split(' ').at(-1);
  await call('restore_file', { recovery_id: id });
  assert.equal(fs.readFileSync(path.join(root, b), 'utf8'), 'Y\r\nB\r\n');
});
test('TSX diagnostics and symbol navigation use project configuration and compiler libraries', async t => {
  const { call } = await startTestSession(t);
  const path = 'view.tsx';
  await call('create_file', {
    path: 'tsconfig.json',
    content: JSON.stringify({
      compilerOptions: { jsx: 'preserve', strict: true, skipLibCheck: true },
      include: ['*.tsx'],
    }),
  });
  await call('create_file', {
    path,
    content:
      'const value: string = 42;\nconst result=value;\ndeclare namespace JSX { interface IntrinsicElements { div: {} } }\nconst element=<div/>;',
  });
  const diagnostics = await call('check_types', { path });
  assert.match(diagnostics, /view.tsx:1:7 TS2322/);
  assert.doesNotMatch(diagnostics, /TS2318|TS7026/);
  assert.match(await call('inspect_symbol', { path, action: 'hover', line: 1, column: 7 }), /value: string/);
  assert.match(await call('inspect_symbol', { path, action: 'definition', line: 2, column: 14 }), /view.tsx:1:7/);
  await call('edit_file', { path, old_text: '42', new_text: '"ok"' });
  assert.match(await call('check_types', {}), /No diagnostics/);
});
test('notebook edits clear outputs, project info, checklist and read-only Git status', async t => {
  const { root, call } = await startTestSession(t);
  const path = 'code.ipynb';
  await call('create_file', {
    path,
    content: JSON.stringify({
      cells: [{ cell_type: 'code', source: ['print(1)'], outputs: [{ text: ['1'] }], execution_count: 1 }],
    }),
  });
  assert.match(await call('notebook', { path, cell: 1 }), /print/);
  await call('notebook', { path, cell: 1, new_source: 'print(2)' });
  assert.deepEqual(JSON.parse(await call('notebook', { path, cell: 1 })), { source: 'print(2)', outputs: [] });
  assert.match(await call('project_info', {}), /build.cjs/);
  const items = [{ title: 'check', status: 'pending' }];
  await call('task_list', { items });
  assert.deepEqual(JSON.parse(await call('task_list', {})), items);
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  assert.match(await call('git_changes', { view: 'status' }), /code.ipynb/);
});
