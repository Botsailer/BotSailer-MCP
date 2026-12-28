import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitArguments } from './fit-arguments';

const text = { type: 'string' };
const change = { path: text, old_text: text, new_text: text, start_line: { type: 'integer' } };
const schema = {
  type: 'object',
  properties: { ...change, preview: { type: 'boolean' }, edits: { type: 'array', items: { properties: change } } },
};

test('fits names and types that have one meaning', () => {
  assert.deepEqual(
    fitArguments(schema, { filePath: 'a.ts', old_string: '1', newString: '{"b":2}', start_line: '3', preview: 'true' }),
    { path: 'a.ts', old_text: '1', new_text: '{"b":2}', start_line: 3, preview: true },
  );
  assert.deepEqual(fitArguments(schema, { edits: '[{"file_path":"a","new_string":"b"}]' }), {
    edits: [{ path: 'a', new_text: 'b' }],
  });
});

test('leaves everything else for the tool to judge', () => {
  const args = { path: 'a', filePath: 'b', start_line: 'three', extra: 1 };
  assert.deepEqual(fitArguments(schema, args), args);
  assert.deepEqual(fitArguments(undefined, args), args);
});
