import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectedError } from './expected-errors';

test('expectedError covers only notices that need no report', () => {
  assert.equal(expectedError('ResizeObserver loop completed with undelivered notifications.'), 'page');
  assert.equal(expectedError('ResizeObserver loop limit exceeded'), 'page');
  assert.equal(expectedError('Uncaught Error: Extension context invalidated.'), 'reloaded');
  assert.equal(expectedError('ResizeObserver is not defined'), undefined);
  assert.equal(expectedError('Cannot read properties of undefined'), undefined);
  assert.equal(expectedError(undefined), undefined);
});
