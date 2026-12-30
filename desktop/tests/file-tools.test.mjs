import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { ProjectWorkspace } from '../tools/workspace-files.mjs';
import { searchProjectFiles } from '../tools/file-search.mjs';
import { createLocalMcpServer } from '../local-mcp-server.mjs';

function createProject(t, files = {}) {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-files-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  fs.mkdirSync(root);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  const project = new ProjectWorkspace(root, path.join(temp, 'Recovery'));
  const read = name => fs.readFileSync(path.join(root, name));
  const edit = args => project.runFileTool('edit_file', args);
  return { project, root, read, edit };
}

test('edits keep the encoding and line endings of the file', t => {
  const utf16 = Buffer.from('\uFEFFName=Zoë\r\nLast=1\r\n', 'utf16le');
  const { read, edit, project } = createProject(t, {
    'utf16.ini': utf16,
    'utf16be.ini': Buffer.from(utf16).swap16(),
    'ansi.txt': Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
    'bom.txt': '\uFEFFone\n',
    'mixed.txt': 'one\r\ntwo\nthree\r\nfour\r\n',
    'logo.bin': Buffer.from([1, 0, 2, 0]),
  });
  edit({ path: 'utf16.ini', old_text: 'Last=1', new_text: 'Last=2\nNext=3' });
  assert.deepEqual(read('utf16.ini'), Buffer.from('\uFEFFName=Zoë\r\nLast=2\r\nNext=3\r\n', 'utf16le'));
  edit({ path: 'utf16be.ini', old_text: 'Last=1', new_text: 'Last=2' });
  assert.deepEqual(read('utf16be.ini'), Buffer.from('\uFEFFName=Zoë\r\nLast=2\r\n', 'utf16le').swap16());
  edit({ path: 'ansi.txt', old_text: 'café', new_text: 'cafés' });
  assert.deepEqual([...read('ansi.txt')], [0x63, 0x61, 0x66, 0xe9, 0x73, 0x0a]);
  assert.throws(() => edit({ path: 'ansi.txt', old_text: 'cafés', new_text: '日本' }), /windows-1252/);
  edit({ path: 'bom.txt', old_text: 'one', new_text: 'two' });
  assert.equal(read('bom.txt').toString(), '\uFEFFtwo\n');
  edit({ path: 'mixed.txt', old_text: 'three', new_text: '3' });
  assert.equal(read('mixed.txt').toString(), 'one\r\ntwo\n3\r\nfour\r\n');
  assert.throws(() => edit({ path: 'logo.bin', old_text: 'a', new_text: 'b' }), /Binary/);

  const paths = ['utf16.ini', 'ansi.txt', 'mixed.txt', 'logo.bin', 'missing.txt'];
  const rows = project
    .runFileTool('file_info', { paths })
    .split('\n')
    .map(row => JSON.parse(row));
  assert.deepEqual(
    rows.map(r => r.encoding),
    ['utf-16le', 'windows-1252', 'utf-8', undefined, undefined],
  );
  assert.equal(rows[0].bom, true);
  assert.equal(rows[0].lines, 3);
  assert.equal(rows[0].line_endings, 'crlf');
  assert.equal(rows[1].size_bytes, 6);
  assert.equal(rows[2].line_endings, 'mixed');
  assert.equal(rows[3].type, 'binary file');
  assert.equal(rows[4].error, 'Not found');
});

test('edits forgive spacing and copied line numbers, but never guess', t => {
  const source = 'function a() {\n    if (x) {\n        run();\n    }\n}\n\nfunction b() {\n    run();\n}\n';
  const { read, edit } = createProject(t, { 'a.js': source });
  // Two-space indentation from the model becomes the four spaces of the file.
  const { text } = edit({
    path: 'a.js',
    old_text: '  if (x) {\n    run();\n  }',
    new_text: '  if (y) {\n    run();\n    stop();\n  }',
  });
  assert.equal(
    read('a.js').toString(),
    source.replace('if (x) {\n        run();', 'if (y) {\n        run();\n        stop();'),
  );
  assert.match(text, /4 \| {9}stop\(\);/);
  edit({ path: 'a.js', old_text: '8 | function b() {', new_text: '8 | function c() {' });
  assert.match(read('a.js').toString(), /^function c\(\) \{$/m);
  // Several matches name their lines. A range picks one.
  assert.throws(() => edit({ path: 'a.js', old_text: 'run();', new_text: 'go();' }), /2 places.*Lines 3, 9/);
  edit({ path: 'a.js', old_text: 'run();', new_text: 'go();', start_line: 8 });
  assert.match(read('a.js').toString(), /run\(\);[^]*go\(\);/);
  // A near miss changes nothing and shows the real text.
  const before = read('a.js').toString();
  assert.throws(() => edit({ path: 'a.js', old_text: 'function aa() {', new_text: 'x' }), /1 \| function a\(\) \{/);
  assert.throws(
    () => edit({ path: 'a.js', old_text: 'missing line', new_text: 'function c() {' }),
    /already there at line 8/,
  );
  assert.throws(
    () =>
      edit({
        edits: [
          { path: 'a.js', old_text: 'go();', new_text: 'x();' },
          { path: 'a.js', old_text: 'nope', new_text: '' },
        ],
      }),
    /Edit 2 of 2 failed, so nothing was written/,
  );
  assert.equal(read('a.js').toString(), before);
});

test('undo restores every kind of change and refuses to discard newer work', t => {
  const { project, root, read, edit } = createProject(t, { 'a.txt': 'one\n', 'gone.txt': 'keep me\n', 'old.txt': 'm' });
  const run = (name, args) => project.runFileTool(name, args).changes[0];
  const first = edit({ path: 'a.txt', old_text: 'one', new_text: 'two\nthree' }).changes[0];
  assert.deepEqual(
    { ...first, recovery_id: '' },
    { action: 'edited', path: 'a.txt', added: 2, removed: 1, recovery_id: '' },
  );
  const second = edit({ path: 'a.txt', old_text: 'two', new_text: '2' }).changes[0];
  const created = run('create_file', { path: 'new/deep/b.txt', content: 'b' });
  const replaced = run('create_file', { path: 'new/deep/b.txt', content: 'c', overwrite: true });
  const deleted = run('delete_file', { path: 'gone.txt' });
  const moved = run('move_file', { path: 'old.txt', destination: 'moved/new.txt' });
  const undo = (...changes) => project.runFileTool('undo_changes', { recovery_ids: changes.map(c => c.recovery_id) });

  assert.throws(() => undo(first), /changed since/);
  const all = [moved, deleted, replaced, created, second, first];
  assert.deepEqual(
    undo(...all).undone,
    all.map(c => c.recovery_id),
  );
  assert.equal(read('a.txt').toString(), 'one\n');
  assert.equal(read('gone.txt').toString(), 'keep me\n');
  assert.equal(read('old.txt').toString(), 'm');
  assert.equal(fs.existsSync(path.join(root, 'new/deep/b.txt')), false);

  // The user typed something after the AI's edit.
  const late = edit({ path: 'a.txt', old_text: 'one', new_text: 'ai' }).changes[0];
  const other = run('create_file', { path: 'c.txt', content: 'c' });
  fs.writeFileSync(path.join(root, 'a.txt'), 'mine\n');
  const partial = undo(other, late);
  assert.deepEqual(partial.undone, [other.recovery_id]);
  assert.match(partial.text, /Stopped: a\.txt has changed since/);
  assert.equal(read('a.txt').toString(), 'mine\n');
});

test('search handles globs, regular expressions, context, ignored files and changed files', t => {
  const { project, root } = createProject(t, {
    '.gitignore': 'ignored/\n',
    'src/app.ts': 'const alpha = 1;\nconst beta = alpha;\nexport { beta };\n',
    'src/view.tsx': 'alpha\n',
    'docs/readme.md': 'Alpha\n',
    'ignored/x.ts': 'alpha\n',
    'node_modules/y.ts': 'alpha\n',
  });
  const search = args => searchProjectFiles(project, args);
  const check = () => {
    assert.match(search({ query: 'alpha' }), /src\/app\.ts:1: const alpha = 1;[^]*docs|docs[^]*src\/app\.ts:1:/);
    assert.match(
      search({ query: 'alpha', case_sensitive: true, glob: '*.{ts,tsx}', files_only: true }),
      /app\.ts \(2\)/,
    );
    assert.doesNotMatch(search({ query: 'alpha', exclude: '*.tsx' }), /view/);
    assert.match(search({ query: '^export|^import', regex: true }), /app\.ts:3: export/);
    assert.match(search({ query: 'beta = ', context: 1 }), /  1 \| const alpha[^]*> 2 \| const beta[^]*  3 \| export/);
    assert.match(search({ glob: 'src/**/*.ts' }), /^src\/app\.ts\n\[1 files\]$/);
    assert.match(search({ query: 'nothing here' }), /^No matches\. Searched \d+ files\.$/);
  };
  check();
  execFileSync('git', ['init', '-q'], { cwd: root });
  check();
  assert.doesNotMatch(search({ query: 'alpha' }), /ignored|node_modules/);
  assert.match(search({ query: 'alpha', path: 'ignored', include_ignored: true }), /ignored\/x\.ts:1/);
  // Cached text must not outlive a change.
  project.runFileTool('edit_file', { path: 'src/view.tsx', old_text: 'alpha', new_text: 'gamma' });
  assert.match(search({ query: 'gamma' }), /view\.tsx:1: gamma/);
  assert.throws(() => search({ query: '(a+)+$', regex: true, path: 'src/slow.txt' }), /ENOENT/);
  fs.writeFileSync(path.join(root, 'src/slow.txt'), 'a'.repeat(40) + '!');
  assert.throws(() => search({ query: '(a+)+$', regex: true, path: 'src/slow.txt' }), /too slow/);
});

test('calls wait for each other, can be cancelled and report changes to the extension', async t => {
  const { project, root } = createProject(t, { 'src/a.txt': 'one\n' });
  const asked = [];
  let answer = () => {};
  const server = createLocalMcpServer(project, (name, args, _origin, signal) => {
    asked.push([name, args]);
    if (args.path !== 'slow.txt') return true;
    return new Promise(resolve => {
      answer = resolve;
      signal.addEventListener('abort', () => resolve(false), { once: true });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = new URL('http://127.0.0.1:' + server.address().port + '/sse');
  const client = new Client({ name: 'fixture', version: '1' });
  t.after(async () => {
    await client.close();
    server.stop();
  });
  const headers = { Origin: 'chrome-extension://' + 'a'.repeat(32) };
  await client.connect(new SSEClientTransport(url, { requestInit: { headers } }));
  const call = (name, args, options) => client.callTool({ name, arguments: args }, undefined, options);

  const slow = call('create_file', { path: 'slow.txt', content: 's' });
  // Each call is its own HTTP request, so leave a moment for them to arrive in this order.
  await delay(50);
  const one = call('edit_file', { path: 'src/a.txt', old_text: 'one', new_text: 'two' });
  await delay(50);
  const two = call('edit_file', { path: 'src/a.txt', old_text: 'two', new_text: 'three' });
  const edits = Promise.all([one, two]);
  await delay(200);
  assert.equal(asked.length, 1);
  answer(true);
  assert.ok(!(await slow).isError);
  const [first, second] = await edits;
  assert.equal(fs.readFileSync(path.join(root, 'src/a.txt'), 'utf8'), 'three\n');
  const change = first._meta['botsailer.app/files'].changes[0];
  assert.equal(change.path, 'src/a.txt');

  // Cancelling frees the queue at once.
  const stop = new AbortController();
  const cancelled = call('create_file', { path: 'slow.txt', content: 's' }, { signal: stop.signal });
  await delay(100);
  stop.abort();
  await assert.rejects(cancelled);
  const missing = await call('read_file', { path: 'a.txt' });
  assert.match(missing.content[0].text, /was not found\. Did you mean src\/a\.txt\?/);

  const ids = [second, first].map(r => r._meta['botsailer.app/files'].changes[0].recovery_id);
  const undone = await call('undo_changes', { recovery_ids: ids });
  assert.deepEqual(undone._meta['botsailer.app/files'].undone, ids);
  assert.deepEqual(asked.at(-1)[1].files, [path.join('src', 'a.txt')]);

  // Stopping a command ends its process.
  const running = new AbortController();
  const command = call(
    'run_terminal',
    { command: 'node -e "setInterval(() => {}, 1000)"' },
    { signal: running.signal },
  );
  await delay(1500);
  running.abort();
  await assert.rejects(command);
  await delay(1500);
  const next = await call('run_terminal', { command: 'node -v' });
  assert.ok(!next.isError, next.content[0].text);
});
