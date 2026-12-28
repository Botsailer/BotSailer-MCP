import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeCallProblem, readRecords } from './jsonRecords';

const start = '{"type": "function_call_start", "name": "edit_file", "call_id": 1}';
const end = '{"type": "function_call_end", "call_id": 1}';
const call = (...params: string[]) => [start, ...params, end].join('\n');
const values = (content: string) =>
  readRecords(content)
    .filter(r => r.value?.type === 'parameter')
    .map(r => r.value!.value);

test('reads code with braces, pretty printing, raw line breaks and stray escapes', () => {
  const pretty = call(
    '{\n  "type": "parameter",\n  "key": "edits",\n  "value": [\n    {"old_text": "if (a) { b(); }", "new_text": "}"},\n  ]\n}',
  );
  assert.deepEqual(values(pretty), [[{ old_text: 'if (a) { b(); }', new_text: '}' }]]);
  assert.equal(describeCallProblem(pretty), null);
  const raw = call('{"type": "parameter", "key": "new_text", "value": "one\n\ttwo \\d+"}');
  assert.deepEqual(values(raw), ['one\n\ttwo \\d+']);
  assert.equal(describeCallProblem(raw), null);
  assert.deepEqual(values(start + '{"type":"parameter","key":"a","value":"x"}' + end), ['x']);
});

test('a call that is only partly readable is reported, never guessed', () => {
  const quoted = call('{"type": "parameter", "key": "new_text", "value": "say "hi" now"}');
  assert.match(describeCallProblem(quoted)!, /^Nothing was run\. The "new_text" parameter is not valid JSON/);
  const cut = [start, '{"type": "parameter", "key": "content", "value": "half of'].join('\n');
  assert.match(describeCallProblem(cut)!, /^Nothing was run\./);
  assert.match(describeCallProblem(start)!, /stopped before its function_call_end/);
});
