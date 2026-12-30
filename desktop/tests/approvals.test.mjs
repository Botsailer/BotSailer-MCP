import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApprovals, formatValue, screenSwitch, describeTool } from '../approvals.mjs';
import { screenTools } from '../tools/screen.mjs';

const mine = 'chrome-extension://' + 'a'.repeat(32);
const other = 'chrome-extension://' + 'b'.repeat(32);
function setup(options) {
  let waiting;
  const approvals = createApprovals({ onRequest: request => (waiting = request), ...options });
  const ask = (name, { origin = mine, automation, signal = new AbortController().signal } = {}) =>
    approvals.request(name, {}, origin, signal, undefined, automation);
  return { approvals, ask, waiting: () => waiting, answer: choice => approvals.answer(waiting.id, choice) };
}

test('nothing is approved at the start', async () => {
  const { approvals, ask, waiting, answer } = setup();
  assert.ok(Object.values(approvals.switches).every(on => !on));
  const call = ask('read_file', { automation: 'chat' });
  assert.ok(waiting());
  answer('decline');
  assert.equal(await call, false);
});

test('a switch turned on before the first request approves it', async () => {
  const { approvals, ask, waiting, answer } = setup();
  approvals.setSwitch('autonomous', true);
  assert.equal(await ask('run_terminal', { automation: 'chat' }), true);
  assert.equal(waiting(), undefined);
  const plain = ask('read_file');
  assert.ok(waiting(), 'Other chats still ask');
  answer('decline');
  await plain;
});

test('seeing and controlling the screen each need their own switch', async () => {
  assert.deepEqual(Object.keys(screenSwitch).sort(), Object.keys(screenTools).sort(), 'Every screen tool is listed');
  for (const name of Object.keys(screenTools)) assert.notEqual(describeTool(name), name);
  const { approvals, ask, waiting, answer } = setup();
  approvals.setSwitch('everything', true);
  approvals.setSwitch('screen', true);
  assert.equal(await ask('take_screenshot'), true);
  const click = ask('control_computer');
  assert.equal(waiting().always, 'Always, mouse and keyboard');
  answer('always');
  assert.equal(await click, true);
  assert.equal(approvals.switches.control, true);
  // Without a chat switch, the screen switches alone approve nothing.
  approvals.setSwitch('everything', false);
  const shot = ask('take_screenshot');
  assert.ok(waiting());
  answer('decline');
  await shot;
});

test('switches do not pass to another browser extension', async () => {
  const { approvals, ask, waiting, answer } = setup({ extension: mine });
  approvals.setSwitch('everything', true);
  const call = ask('read_file', { origin: other });
  assert.equal(waiting().unknownExtension, true);
  answer('always');
  assert.equal(await call, true);
  assert.equal(approvals.extension, other);
  assert.ok(Object.values(approvals.switches).every(on => !on));
});

test('a late click, a timeout, a cancelled call and "Turn all off" never approve', async () => {
  const { approvals, ask, waiting, answer } = setup({ timeoutMs: 30 });
  const first = ask('read_file');
  const late = waiting().id;
  assert.equal(await first, false, 'Timed out');
  const controller = new AbortController();
  const second = ask('read_file', { signal: controller.signal });
  approvals.answer(late, 'allow');
  assert.ok(waiting());
  controller.abort();
  assert.equal(await second, false);
  const third = ask('read_file');
  approvals.stopAll();
  assert.equal(await third, false);
  assert.equal(waiting(), undefined);
  const fourth = ask('read_file');
  answer('allow');
  assert.equal(await fourth, true);
});

test('shows characters that could hide part of a command', () => {
  assert.equal(formatValue('a\u202eb'), 'a\\u202eb');
  assert.equal(formatValue('a\u0008b'), '"a\\bb"');
});
