// Run: pnpm dlx tsx --test pages/content/src/components/sidebar/Instructions/localPcNote.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateInstructionsCompact, localPcNote } from './instructionGeneratorCompact';
import { generateInstructionsJson } from './instructionGeneratorJson';

const tool = (name: string) => ({ name, description: name + ' description.', schema: '{"type":"object"}' });

test('both prompts explain the HTTP and terminal tools only while they are enabled', () => {
  (globalThis as any).window = { location: { hostname: 'venice.ai' } };
  for (const generate of [generateInstructionsCompact, generateInstructionsJson]) {
    const all = generate([tool('read_file'), tool('http_request'), tool('run_terminal')]);
    assert.match(all, /axios[^]*their own internet connection[^]*run_terminal runs any command/);
    assert.doesNotMatch(generate([tool('read_file'), tool('http_request')]), /run_terminal/);
    assert.doesNotMatch(generate([tool('read_file')]), /THE USER'S PC|axios/);
  }
  assert.equal(localPcNote([]), '');
});

test('both prompts ask for complete questions in normal text', () => {
  (globalThis as any).window = { location: { hostname: 'venice.ai' } };
  for (const generate of [generateInstructionsCompact, generateInstructionsJson])
    assert.equal(generate([tool('read_file')]).split('ASKING THE USER').length, 2);
});
