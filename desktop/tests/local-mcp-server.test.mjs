import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { ProjectWorkspace } from '../tools/workspace-files.mjs';
import { createLocalMcpServer } from '../local-mcp-server.mjs';
import { readHeaderField } from '../tools/skills.mjs';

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

test('finds installed skills, loads supporting files and stays inside each skill', async t => {
  const { call, root, temp, requests } = await startTestSession(t);
  const home = path.join(temp, 'Home');
  const previous = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  t.after(() => {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  process.env.USERPROFILE = process.env.HOME = home;
  const addSkill = (folder, name, description, body = 'Body of ' + name) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
  };
  fs.mkdirSync(home);
  assert.match(await call('list_skills', {}), /No skills are installed/);

  const impeccable = path.join(home, '.agents/skills/impeccable');
  addSkill(impeccable, 'impeccable', '"Frontend design: polish"');
  fs.mkdirSync(path.join(impeccable, 'reference'));
  fs.writeFileSync(path.join(impeccable, 'reference/color.md'), 'Use OKLCH');
  fs.mkdirSync(path.join(home, '.claude/skills'), { recursive: true });
  fs.symlinkSync(impeccable, path.join(home, '.claude/skills/impeccable'), 'junction');
  addSkill(path.join(home, '.claude/skills/computer-use'), 'computer-use', 'Claude desktop control');
  addSkill(path.join(home, '.codex/skills/.system/computer-use'), 'computer-use', 'Codex desktop control');
  addSkill(path.join(home, '.claude/skills/.trash/old'), 'removed', 'Deleted skill');
  addSkill(path.join(home, '.claude/plugins/marketplaces/m/skills/catalog'), 'catalog', 'Not installed');
  for (const version of ['1.9.0', '1.10.0'])
    addSkill(path.join(home, '.claude/plugins/cache/m/p', version, 'skills/video'), 'video', 'Version ' + version);
  addSkill(path.join(root, '.cursor/skills/local'), 'local', 'Project skill');
  // A project link must not expose a folder elsewhere on the PC.
  addSkill(path.join(temp, 'private'), 'private', 'Outside');
  fs.symlinkSync(path.join(temp, 'private'), path.join(root, '.cursor/skills/private'), 'junction');
  fs.writeFileSync(path.join(home, 'secret.txt'), 'secret');
  fs.symlinkSync(home, path.join(impeccable, 'escape'), 'junction');

  const names = (await call('list_skills', {}))
    .split('\n')
    .slice(1)
    .map(line => line.split(' ')[1]);
  assert.deepEqual(names.sort(), ['codex:computer-use', 'computer-use', 'impeccable', 'local', 'video']);
  assert.match(await call('list_skills', { query: 'version' }), /Version 1\.10\.0/);
  assert.match(await call('list_skills', { query: 'DESIGN polish' }), /^1 of 5[^]*Frontend design: polish/);
  assert.match(await call('list_skills', { query: 'nothing here' }), /No match among 5/);

  assert.match(await call('use_skill', { name: 'impeccable' }), /reference\/color\.md[^]*Body of impeccable/);
  assert.equal(await call('use_skill', { name: 'impeccable', file: 'reference/color.md' }), 'Use OKLCH');
  for (const file of ['../../../secret.txt', 'escape/secret.txt', path.join(home, 'secret.txt')])
    assert.doesNotMatch(await call('use_skill', { name: 'impeccable', file }, true), /^secret/);
  await call('use_skill', { name: 'private' }, true);
  assert.ok(requests.includes('list_skills') && requests.includes('use_skill'), 'Skills require desktop approval');
});
test('reads quoted, folded and multi-line skill headers', () => {
  const read = value =>
    readHeaderField('---\r\nname: x\r\ndescription: ' + value + '\r\nlicense: MIT\r\n---\r\n', 'description');
  assert.equal(read('plain: text'), 'plain: text');
  assert.equal(read('"a \\"b\\""'), 'a "b"');
  assert.equal(read("'it''s'"), "it's");
  assert.equal(read('>-\r\n  one\r\n  two'), 'one two');
  assert.equal(read('one\r\n  two'), 'one two');
  assert.equal(readHeaderField('No header', 'name'), '');
});

test('accepts an extension with access to all sites, which sends GET without Origin', async t => {
  const { url } = await startTestSession(t);
  const open = headers => new Promise((resolve, reject) => http.get(url, { headers }, resolve).on('error', reject));
  const extensionGet = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'cors' };
  for (const headers of [
    { ...extensionGet, 'Sec-Fetch-Mode': 'navigate' },
    { ...extensionGet, 'Sec-Fetch-Site': 'cross-site' },
    { ...extensionGet, 'Sec-Fetch-Site': 'same-site' },
    { ...extensionGet, 'Sec-Fetch-Site': 'same-origin' },
    { ...extensionGet, Origin: 'https://venice.ai' },
    { ...extensionGet, Origin: 'null' },
  ]) {
    const refused = await open(headers);
    refused.resume();
    assert.equal(refused.statusCode, 403, JSON.stringify(headers));
  }
  const stream = await open(extensionGet);
  assert.equal(stream.statusCode, 200);
  const [chunk] = await once(stream, 'data');
  const messages = new URL(/data: (\S+)/.exec(chunk)[1], url);
  const post = Origin =>
    fetch(messages, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...extensionGet, ...(Origin && { Origin }) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }).then(response => response.status);
  assert.equal(await post(), 403);
  assert.equal(await post(origin), 202);
  assert.equal(await post('chrome-extension://' + 'b'.repeat(32)), 403, 'The session belongs to the first extension');
  stream.destroy();
});

async function startEchoServer(t, handler) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => handler(req, res, Buffer.concat(chunks).toString()));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}
test('http_request sends any method, header and body and reports the full response', async t => {
  const { call, requests } = await startTestSession(t);
  const seen = [];
  const other = await startEchoServer(t, (req, res) => res.end(JSON.stringify(req.headers)));
  const base = await startEchoServer(t, (req, res, body) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers, raw: req.rawHeaders, body });
    if (req.url === '/slow') return;
    if (req.url === '/missing') return res.writeHead(404).end('nope');
    if (req.url === '/binary') return res.end(Buffer.from([1, 0, 2]));
    if (req.url === '/away') return res.writeHead(307, { Location: other + '/landing' }).end();
    if (req.url === '/form') return res.writeHead(302, { Location: '/done' }).end();
    res.setHeader('Set-Cookie', ['a=1', 'b=2']);
    res.setHeader('Content-Encoding', 'gzip');
    res.end(zlib.gzipSync('héllo ' + req.method));
  });
  const url = base + '/api?q=1';

  const headers = {
    Host: 'api.example.com',
    Origin: 'https://example.com',
    Cookie: 'session=x',
    'User-Agent': 'Custom/1',
    'X-Number': 5,
    'X-Many': ['one', 'two'],
  };
  const put = await call('http_request', { url, method: 'put', headers, body: { a: [1, 'é'] } });
  assert.match(put, /^HTTP 200 OK\nPUT http/);
  assert.match(put, /Set-Cookie: a=1\nSet-Cookie: b=2/);
  assert.match(put, /héllo PUT$/);
  assert.equal(seen[0].body, '{"a":[1,"é"]}');
  assert.equal(seen[0].headers.host, 'api.example.com');
  assert.equal(seen[0].headers.origin, 'https://example.com');
  assert.equal(seen[0].headers.cookie, 'session=x');
  assert.equal(seen[0].headers['user-agent'], 'Custom/1');
  assert.equal(seen[0].headers['x-number'], '5');
  assert.equal(seen[0].headers['content-type'], 'application/json');
  assert.equal(seen[0].raw.filter(value => value === 'X-Many').length, 2);

  await call('http_request', { url, method: 'POST', headers: { 'content-type': 'text/xml' }, body: '<a/>' });
  assert.deepEqual([seen[1].body, seen[1].headers['content-type']], ['<a/>', 'text/xml']);
  for (const method of ['GET', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'PROPFIND']) {
    assert.match(await call('http_request', { url, method }), /^HTTP 200/);
    assert.equal(seen.at(-1).method, method);
  }

  assert.match(await call('http_request', { url: base + '/missing' }), /^HTTP 404 Not Found[^]*nope$/);
  assert.match(await call('http_request', { url: base + '/binary' }), /Binary body, 3 bytes/);
  assert.match(await call('http_request', { url: base + '/form', method: 'POST', body: 'x' }), /Redirected 302/);
  assert.deepEqual([seen.at(-1).method, seen.at(-1).body], ['GET', '']);
  assert.match(await call('http_request', { url: base + '/form', follow_redirects: false }), /^HTTP 302/);
  const moved = await call('http_request', {
    url: base + '/away',
    headers: { Authorization: 'secret', 'X-A': 'kept' },
  });
  assert.match(moved, /"x-a":"kept"/);
  assert.doesNotMatch(moved, /secret/, 'Credentials must not follow a redirect to another site');

  assert.match(await call('http_request', { url: base + '/slow', timeout_seconds: 1 }, true), /within 1 seconds/);
  assert.match(await call('http_request', { url: 'file:///C:/Windows/win.ini' }, true), /Only http and https/);
  const count = seen.length;
  await call('http_request', { url, headers: { 'X-Bad': 'a\r\nInjected: 1' } }, true);
  assert.equal(seen.length, count);
  assert.ok(requests.includes('http_request'), 'Requests need desktop approval');
});
test('run_terminal runs any command in each shell', { skip: process.platform !== 'win32' }, async t => {
  const { call, root, requests, url } = await startTestSession(t);
  fs.mkdirSync(path.join(root, 'sub dir'));
  const run = (command, options, failed) => call('run_terminal', { command, ...options }, failed);

  assert.match(
    await run('$x = "é ✓"; Write-Output "$x | `"quoted`""\nnode -p "6*7"'),
    /^Exit code 0\né ✓ \| "quoted"\r?\n42/,
  );
  assert.match(await run('(Get-Location).Path', { path: 'sub dir' }), /sub dir/);
  assert.match(await run('node -e "process.exit(3)"', {}, true), /^Exit code 3/);
  const failed = await run('Get-Item missing-file', {}, true);
  assert.match(failed, /^Exit code 1[^]*missing-file/);
  assert.doesNotMatch(failed, /CLIXML/);
  assert.match(await run('echo "a b" && echo é&& exit 4', { shell: 'cmd' }, true), /^Exit code 4\n"a b"\s+é/);
  assert.match(await run('echo "x & y" ^& !z!', { shell: 'cmd' }), /\n"x & y" & !z!/);
  assert.match(
    await run('for i in 1 2; do echo "n$i"; done | tail -1; uname', { shell: 'bash' }),
    /\nn2\n(MINGW|MSYS|UCRT)/,
  );
  await run('echo x', { path: '../' }, true);

  // A server keeps running while the AI edits files and sends requests to it.
  const script =
    "require('http').createServer((q,r)=>r.end('up')).listen(0,function(){console.log('port '+this.address().port)})";
  fs.writeFileSync(path.join(root, 'server.cjs'), script);
  const started = await run('node server.cjs');
  const job_id = /^Running\..*job_id ([\w-]+)/.exec(started)[1];
  const port = /port (\d+)/.exec(started)[1];
  assert.match(await call('http_request', { url: 'http://localhost:' + port }), /up$/);
  await call('create_file', { path: 'during.txt', content: 'ok' });
  assert.match(await run('echo second', {}, true), /still running.*job_id/);

  // The browser may reconnect. The same extension keeps its job and other extensions cannot see it.
  const connect = async Origin => {
    const client = new Client({ name: 'again', version: '1' });
    await client.connect(new SSEClientTransport(url, { requestInit: { headers: { Origin } } }));
    t.after(() => client.close());
    return async name => (await client.callTool({ name, arguments: { job_id } })).content[0].text;
  };
  const stranger = await connect('chrome-extension://' + 'b'.repeat(32));
  assert.match(await stranger('command_status'), /No matching job/);
  assert.match(await stranger('cancel_command'), /No matching/);
  const again = await connect(origin);
  assert.match(await again('command_status'), /^Running/);
  assert.match(await again('cancel_command'), /^Stopped .*node\.exe/);
  assert.match(await call('command_status', { job_id }, true), /^Exit code/);
  assert.match(await call('http_request', { url: 'http://localhost:' + port }, true), /ECONNREFUSED/);
  assert.ok(requests.includes('run_terminal'), 'Terminal commands need desktop approval');
});
test(
  'a program left in the background neither blocks commands nor survives cancel_command',
  { skip: process.platform !== 'win32' },
  async t => {
    const { call, root } = await startTestSession(t);
    // Ends itself, in case the test fails before stopping it.
    fs.writeFileSync(path.join(root, 'idle.cjs'), "console.log('pid ' + process.pid); setTimeout(() => {}, 25000)");
    const isAlive = pid => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    const leftBehind = async (command, shell) => {
      const result = await call('run_terminal', { command, shell });
      assert.match(result, /^Exit code 0\nLeft running in the background: [^\n]*node\.exe/);
      const pid = Number(/^pid (\d+)/m.exec(result)[1]);
      assert.ok(isAlive(pid));
      return { pid, job_id: /job_id ([\w-]+)/.exec(result)[1] };
    };
    const first = await leftBehind('Start-Process -NoNewWindow node idle.cjs; Start-Sleep 1', 'powershell');
    const second = await leftBehind('node idle.cjs & sleep 1', 'bash');
    const third = await leftBehind('start /b node idle.cjs & ping -n 2 127.0.0.1 >nul', 'cmd');

    for (const { pid, job_id } of [first, second]) {
      assert.match(await call('cancel_command', { job_id }), new RegExp('^Stopped .*' + pid));
      assert.equal(isAlive(pid), false);
      assert.equal(await call('cancel_command', { job_id }, true), 'Already ended.');
    }
    // CMD hides which program is its own. It is named but not stopped on a guess.
    assert.match(
      await call('cancel_command', { job_id: third.job_id }, true),
      new RegExp('for certain.*PID ' + third.pid),
    );
    assert.ok(isAlive(third.pid));
    await call('run_terminal', { command: 'taskkill /PID ' + third.pid + ' /F' });
    assert.equal(isAlive(third.pid), false);
  },
);
