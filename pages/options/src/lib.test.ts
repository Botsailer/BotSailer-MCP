import assert from 'node:assert/strict';
import { test } from 'node:test';
import { originPattern, parseSite, isWindowsHelper } from './lib';

test('shows helper instructions for Windows loopback SSE', () => {
  assert.ok(isWindowsHelper('Win32', 'sse', 'http://localhost:3006/sse'));
});
test('custom servers and other platforms use their own settings', () => {
  assert.ok(!isWindowsHelper('Linux', 'sse', 'http://localhost:3006/sse'));
  assert.ok(!isWindowsHelper('Win32', 'websocket', 'ws://localhost:4000/message'));
  assert.ok(!isWindowsHelper('Win32', 'sse', 'http://localhost:3007/sse'));
});

test('only plain web origins become permissions', () => {
  assert.deepEqual(parseSite('https://example.com:8443/a?b'), {
    host: 'example.com',
    pattern: 'https://example.com/*',
  });
  for (const bad of [
    null,
    '',
    'example.com',
    'file:///etc',
    'chrome://settings',
    'https://*',
    'https://*.com',
    '<all_urls>',
  ])
    assert.equal(parseSite(bad), null, String(bad));
});

test('origin patterns', () => {
  assert.equal(originPattern('https://a.com'), 'https://a.com/*');
  assert.equal(originPattern('https://a.com/'), 'https://a.com/*');
  assert.equal(originPattern('*://*.a.com/*'), '*://*.a.com/*');
});
