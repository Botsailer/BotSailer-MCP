// pnpm exec playwright install chromium && pnpm build && pnpm test:venice
// Runs the desktop tools in this process, on a free port and a temporary project.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const {
  block,
  addTurn,
  sentCount,
  waitForSent,
  lastSent,
  openAutonomousChat,
  launchWithSiteAccess,
} = require('./venice-fixture.cjs');

async function openChatWithHelper(t, files) {
  const { ProjectWorkspace } = await import('../desktop/tools/workspace-files.mjs');
  const { createLocalMcpServer } = await import('../desktop/local-mcp-server.mjs');
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'botsailer-tools-'));
  const root = path.join(temp, 'project');
  fs.mkdirSync(root);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
  const waiting = [];
  const server = createLocalMcpServer(
    new ProjectWorkspace(root, path.join(temp, 'Recovery')),
    (name, args, _o, signal) => {
      if (args.path !== 'slow.txt') return true;
      return new Promise(resolve => {
        waiting.push(resolve);
        signal.addEventListener('abort', () => resolve(false), { once: true });
      });
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.stop();
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const context = await launchWithSiteAccess(t, () => '', `http://127.0.0.1:${server.address().port}/sse`);
  const page = await openAutonomousChat(context);
  let turn = 0;
  const answer = async text => {
    await addTurn(page, text);
    await waitForSent(page, ++turn);
    return lastSent(page);
  };
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const waitForFile = async (name, text) => {
    for (let i = 0; i < 50 && read(name) !== text; i++) await page.waitForTimeout(100);
    assert.equal(read(name), text);
  };
  // The tools arrive a moment after the page.
  for (let i = 0; i < 5; i++) if (/edit_file/.test(await answer(block('tool_lookup', 1, { query: '*' })))) break;
  return { page, root, answer, read, waitForFile, waiting };
}

test('Venice with desktop tools', { concurrency: 2 }, async t => {
  const cases = [];
  cases.push(
    t.test('counts changed files and takes them back', async t => {
      const { page, root, answer, read, waitForFile } = await openChatWithHelper(t, {
        'a.js': 'if (x) {\n  one();\n}\n',
        'b.js': 'b\n',
      });
      const bar = page.locator('#botsailer-work-summary .bar');
      // Pretty-printed arguments with braces in the code used to leave the card spinning.
      const edits = [{ path: 'a.js', old_text: 'if (x) {\n  one();', new_text: 'if (y) {\n  one();\n  two();' }];
      const pretty = [
        '{"type": "function_call_start", "name": "edit_file", "call_id": 1}',
        JSON.stringify({ type: 'parameter', key: 'edits', value: edits }, null, 2),
        '{"type": "function_call_end", "call_id": 1}',
      ].join('\n');
      assert.match(await answer(pretty), /Edited a\.js \+2 -1/);
      assert.match(await bar.innerText(), /1 file changed \+2 −1/);

      const card = page.locator('.function-block').last();
      assert.match(await card.locator('.result-changes').innerText(), /a\.js \+2 −1/);
      await card.locator('.result-undo-button').click();
      await card.getByText('Undone').waitFor();
      await waitForFile('a.js', 'if (x) {\n  one();\n}\n');

      // Other agents' parameter names work too, and the AI hears about the undo once.
      const next = await answer(
        [
          block('edit_file', 1, { filePath: 'a.js', oldString: 'one', newString: 'three' }),
          block('edit_file', 2, { path: 'b.js', old_text: 'b', new_text: 'c' }),
          block('create_file', 3, { path: 'new.txt', content: 'x' }),
        ].join('\n'),
      );
      assert.equal(next.split('The user undid your changes to: a.js').length, 2);
      assert.match(await bar.innerText(), /3 files changed/);
      await bar.locator('button.text').click();
      assert.match(await bar.locator('ul').innerText(), /created\s+new\.txt/);
      await bar.locator('.undo-last').click();
      await page.waitForFunction(() =>
        /2 files changed/.test(document.querySelector('#botsailer-work-summary').shadowRoot.textContent),
      );
      assert.equal(fs.existsSync(path.join(root, 'new.txt')), false);

      // The user has worked on b.js since. It is kept, the other file is reverted.
      fs.writeFileSync(path.join(root, 'b.js'), 'mine\n');
      await bar.locator('.revert-all').click();
      assert.equal(read('a.js').includes('three'), true);
      await bar.locator('.revert-all').click();
      await bar.getByText('b.js has changed since').waitFor();
      await waitForFile('a.js', 'if (x) {\n  one();\n}\n');
      assert.equal(read('b.js'), 'mine\n');
    }),
  );

  cases.push(
    t.test('restores a file from Git and offers Undo', async t => {
      const { page, root, answer, read, waitForFile } = await openChatWithHelper(t, { 'a.js': 'good\n' });
      const git = (...args) =>
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
          cwd: root,
          windowsHide: true,
        });
      git('init', '-q');
      git('config', 'core.autocrlf', 'false');
      git('add', '.');
      git('commit', '-qm', 'First');
      fs.writeFileSync(path.join(root, 'a.js'), 'broken\n');
      assert.match(await answer(block('git_changes', 1, { view: 'diff' })), /-good\s+\+broken/);
      assert.match(await answer(block('git_restore', 1, { paths: ['a.js'] })), /Restored from commit/);
      assert.equal(read('a.js'), 'good\n');
      const card = page.locator('.function-block').last();
      await card.locator('.result-undo-button').click();
      await card.getByText('Undone').waitFor();
      await waitForFile('a.js', 'broken\n');
    }),
  );

  cases.push(
    t.test('stops commands and the programs they leave running', { skip: process.platform !== 'win32' }, async t => {
      const { page, answer } = await openChatWithHelper(t, {
        // Ends itself, in case the test fails before stopping it.
        'idle.cjs': "console.log('pid ' + process.pid); setTimeout(() => {}, 40000)",
      });
      const isAlive = pid => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      };
      const cards = page.locator('.function-block');
      const stop = card => card.locator('.result-stop-command');
      const command = 'Start-Process -NoNewWindow node idle.cjs; Start-Sleep 1';
      const left = await answer(block('run_terminal', 1, { command }));
      assert.match(left, /Left running in the background: [^\n]*node\.exe/);
      const pid = Number(/pid (\d+)/.exec(left)[1]);
      const leftCard = cards.nth((await cards.count()) - 1);

      // It does not block the next command. One that is still running does, and its blocked successor can stop it.
      assert.match(await answer(block('run_terminal', 1, { command: 'echo next' })), /Exit code 0\s+next/);
      assert.match(
        await answer(block('run_terminal', 1, { command: 'node idle.cjs' })),
        /Running\. Call command_status/,
      );
      assert.match(await answer(block('run_terminal', 1, { command: 'echo blocked' })), /A command is still running/);
      await stop(cards.last()).click();
      await cards.last().getByText('Stopped', { exact: true }).waitFor();
      assert.match(await answer(block('run_terminal', 1, { command: 'echo free' })), /Exit code 0\s+free/);

      assert.ok(isAlive(pid));
      await stop(leftCard).click();
      await leftCard.getByText('Stopped', { exact: true }).waitFor();
      assert.equal(isAlive(pid), false);
    }),
  );

  cases.push(
    t.test('stops a call and answers calls that are broken or cut off', async t => {
      const { page, root, answer, waiting } = await openChatWithHelper(t, { 'a.js': 'one\n' });
      const before = await sentCount(page);
      const stopped = answer(block('create_file', 1, { path: 'slow.txt', content: 'x' }));
      const card = page.locator('.function-block').last();
      const bar = page.locator('#botsailer-work-summary .bar');
      await bar.getByText('Running create_file').waitFor();
      assert.equal(waiting.length, 1);
      assert.equal(await sentCount(page), before);
      await card.locator('.stop-call-button').click();
      assert.match(await stopped, /ERROR: The user stopped this call/);
      assert.equal(fs.existsSync(path.join(root, 'slow.txt')), false);
      assert.equal(await page.locator('.stop-call-button').count(), 0);

      // The next call works straight away.
      assert.match(await answer(block('read_file', 1, { path: 'a.js' })), /one/);

      const quoted =
        '{"type": "function_call_start", "name": "create_file", "call_id": 1}\n' +
        '{"type": "parameter", "key": "path", "value": "bad.txt"}\n' +
        '{"type": "parameter", "key": "content", "value": "say "hi" now"}\n' +
        '{"type": "function_call_end", "call_id": 1}';
      assert.match(await answer(quoted), /ERROR: Nothing was run\. The "content" parameter/);
      assert.equal(fs.existsSync(path.join(root, 'bad.txt')), false);

      const whole = block('create_file', 1, { path: 'cut.txt', content: 'whole' });
      assert.match(await answer(whole.slice(0, -50)), /ERROR: Nothing was run\. The call stopped before/);
      assert.equal(await page.locator('.function-block.function-loading').count(), 0);
      assert.equal(fs.existsSync(path.join(root, 'cut.txt')), false);
    }),
  );
  await Promise.all(cases);
});
