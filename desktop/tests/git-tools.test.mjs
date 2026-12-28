import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gitTools, planRestore, runGitTool } from '../tools/git-tools.mjs';
import { pickLogLines, runGitHubTool } from '../tools/github-actions.mjs';
import { ProjectWorkspace } from '../tools/workspace-files.mjs';

function createRepository(t) {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-git-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  fs.mkdirSync(root);
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  };
  const read = name => fs.readFileSync(path.join(root, name), 'latin1');
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  const project = new ProjectWorkspace(root, path.join(temp, 'Recovery'));
  const call = (name, args) => runGitTool(project, name, args);
  return { project, git, write, read, call, root };
}

test('git_changes shows commits, new files and comparisons', t => {
  const { git, write, call } = createRepository(t);
  assert.throws(() => call('git_changes', { view: 'log' }), /No such commit: HEAD/);
  write('a.txt', 'one\n');
  git('add', '.');
  git('commit', '-qm', 'First');
  write('a.txt', 'two\n');
  git('commit', '-qam', 'Second');
  write('a.txt', 'three\n');
  write('new.txt', 'x\n');
  assert.match(call('git_changes', { view: 'diff' }), /not in Git yet:\nnew\.txt\n\n[^]*-two\n\+three/);
  assert.match(call('git_changes', { view: 'diff', commit: 'HEAD~1' }), /-one\n\+three/);
  assert.match(call('git_changes', { view: 'diff', summary: true, path: 'a.txt' }), /^ a\.txt \| 2 \+-/);
  assert.match(call('git_changes', { view: 'show' }), /Second[^]*-one\n\+two/);
  assert.match(call('git_changes', { view: 'log' }), /Second\n.*First/);
  assert.doesNotMatch(call('git_changes', { view: 'show' }), /example\.invalid/);
  git('add', 'a.txt');
  assert.match(call('git_changes', { view: 'staged' }), /\+three/);
  assert.throws(() => call('git_changes', { view: 'show', commit: 'missing' }), /No such commit: missing/);
  assert.equal(gitTools.git_changes[1].commit.safeParse('--output=x').success, false);
  assert.throws(() => call('git_changes', { view: 'diff', path: '../x' }));
});

test('never starts a git.exe from the project', { skip: process.platform !== 'win32' }, t => {
  const { git, write, call } = createRepository(t);
  // Some shells set this variable, which hides the problem.
  const { NoDefaultCurrentDirectoryInExePath: saved } = process.env;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  t.after(() => {
    if (saved !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved;
  });
  write('a.txt', 'a');
  git('add', '.');
  write('git.exe', fs.readFileSync(path.join(process.env.SystemRoot, 'System32/whoami.exe')));
  assert.match(call('git_changes', { view: 'status' }), /A {2}a\.txt\n\?\? git\.exe/);
});

test('git_restore brings back edited, deleted and binary files, and undo takes it back', t => {
  const { project, git, write, read, call, root } = createRepository(t);
  const binary = Buffer.from([0, 255, 13, 10, 7]);
  write('.gitattributes', 'crlf.txt text eol=crlf\n*.big filter=evil\n');
  write('src/a.txt', 'one\n');
  write('src/deep/b.txt', 'b\n');
  write('src/logo.bin', binary);
  write('crlf.txt', 'x\r\ny\r\n');
  write('x.big', 'x');
  git('add', '.');
  git('commit', '-qm', 'First');
  const first = git('rev-parse', 'HEAD').trim();
  write('src/a.txt', 'two\nmore\n');
  git('commit', '-qam', 'Second');

  write('src/a.txt', 'broken\n');
  git('add', 'src/a.txt');
  fs.rmSync(path.join(root, 'src/deep'), { recursive: true });
  write('src/logo.bin', 'oops');
  write('src/mine.txt', 'new\n');
  write('crlf.txt', 'bad\r\n');
  const staged = git('diff', '--cached');

  assert.deepEqual(
    planRestore(project, { paths: ['src'] }).restore.map(file => file.path),
    ['src/a.txt', 'src/deep/b.txt', 'src/logo.bin'],
  );
  const result = call('git_restore', { paths: ['src', 'crlf.txt', '.gitattributes'] });
  assert.equal(read('src/a.txt'), 'two\nmore\n');
  assert.equal(read('src/deep/b.txt'), 'b\n');
  assert.deepEqual(fs.readFileSync(path.join(root, 'src/logo.bin')), binary);
  assert.equal(read('crlf.txt'), 'x\r\ny\r\n');
  assert.equal(read('src/mine.txt'), 'new\n');
  assert.match(result.text, /Already the same as in the commit: \.gitattributes/);
  const change = result.changes.find(c => c.path === 'src/a.txt');
  assert.deepEqual([change.action, change.added, change.removed], ['edited', 2, 1]);
  assert.equal(git('diff', '--cached'), staged, 'Staged changes stay');
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2');

  project.runFileTool('undo_changes', { recovery_ids: result.changes.map(c => c.recovery_id) });
  assert.equal(read('src/a.txt'), 'broken\n');
  assert.equal(read('src/logo.bin'), 'oops');
  assert.equal(fs.existsSync(path.join(root, 'src/deep/b.txt')), false);

  call('git_restore', { paths: ['src/a.txt'], commit: first });
  assert.equal(read('src/a.txt'), 'one\n');

  assert.throws(() => call('git_restore', { paths: ['.'] }), /not the whole project/);
  assert.throws(() => call('git_restore', { paths: ['src/mine.txt'] }), /is not in commit/);
  assert.throws(() => call('git_restore', { paths: ['../x'] }));
  // A repository must not be able to start a program through a filter.
  git('config', 'filter.evil.smudge', 'touch started');
  write('x.big', 'y');
  write('src/a.txt', 'again\n');
  assert.throws(() => call('git_restore', { paths: ['src/a.txt', 'x.big'] }), /uses the Git filter evil/);
  assert.equal(read('src/a.txt'), 'again\n');
  assert.equal(fs.existsSync(path.join(root, 'started')), false);
});

test('github_actions lists runs, failed steps, errors and logs', async t => {
  const { project, git } = createRepository(t);
  const run = {
    id: 7,
    name: 'CI',
    run_number: 3,
    status: 'completed',
    conclusion: 'failure',
    head_branch: 'main',
    head_sha: 'a'.repeat(40),
    event: 'push',
    created_at: '2026-01-01T00:00:00Z',
    display_title: 'Change',
    html_url: 'https://github.com/me/app/actions/runs/7',
  };
  const jobs = [
    { id: 1, name: 'lint', status: 'completed', conclusion: 'success', steps: [] },
    {
      id: 2,
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      steps: [{ number: 4, name: 'Run tests', status: 'completed', conclusion: 'failure' }],
    },
  ];
  const log = [
    'setup',
    'expected 1, got 2',
    '##[error]Process completed with exit code 1.',
    'x',
    'y',
    'cleanup',
    'end',
  ];
  const answers = {
    '/repos/me/app/actions/runs?per_page=12&branch=a%2Fb': { workflow_runs: [run] },
    '/repos/me/app/actions/runs?per_page=1': { workflow_runs: [run] },
    '/repos/me/app/actions/runs/7/jobs?per_page=100': { jobs },
    '/repos/me/app/check-runs/2/annotations?per_page=30': [
      { annotation_level: 'failure', path: 'src/a.ts', start_line: 9, message: 'Type error' },
    ],
    '/repos/me/app/actions/jobs/2/logs': log.map(line => '2026-01-01T00:00:00.0000000Z ' + line).join('\n'),
  };
  const seen = [];
  const request = async (url, { headers }) => {
    seen.push(headers.Authorization);
    assert.ok(url.startsWith('https://api.github.com/'));
    const body = answers[url.slice('https://api.github.com'.length)];
    if (!body) return new Response('', { status: 404 });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const call = (args, token = '') =>
    runGitHubTool(project, args, new AbortController().signal, 5000, { request, token });

  await assert.rejects(call({ view: 'runs' }), /origin remote is not on github\.com/);
  git('remote', 'add', 'origin', 'https://user:hidden@github.com/me/app.git');
  assert.match(await call({ view: 'runs', branch: 'a/b' }), /^me\/app\n7 {2}failure {2}CI #3 {2}main@aaaaaaaa/);
  const details = await call({ view: 'run' });
  assert.match(
    details,
    /1 {2}success {2}lint\n2 {2}failure {2}test\n {2}Failed step 4: Run tests\n {2}Error: src\/a\.ts:9 Type error/,
  );
  await assert.rejects(call({ view: 'log' }), /only with a token/);
  assert.ok(seen.every(value => value === undefined));
  assert.equal(
    await call({ view: 'log', lines: 10 }, 'secret'),
    'Job 2\nLines 1-6 of 7\n' + log.slice(0, 6).join('\n'),
  );
  assert.equal(seen.at(-1), 'Bearer secret');
  await assert.rejects(call({ view: 'log', job_id: 99 }, 'secret'), /token has no access/);
  git('remote', 'set-url', 'origin', 'https://user:hidden@github.com.example.invalid/me/app');
  await assert.rejects(
    call({ view: 'runs' }),
    error => /not on github/.test(error.message) && !/hidden/.test(error.message),
  );
  for (const remote of ['git@github.com:me/app.git', 'ssh://git@github.com/me/app']) {
    git('remote', 'set-url', 'origin', remote);
    assert.match(await call({ view: 'run' }), /Failed step/);
  }
  const long = pickLogLines(
    Array.from({ length: 3000 }, (_, i) => 'line ' + i + ' ' + 'z'.repeat(200)).join('\n'),
    400,
  );
  assert.ok(long.length < 29000 && long.includes('line 2999 '));
});
