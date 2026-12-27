// Run: npx tsx --test chrome-extension/utils/page-actions-privacy.test.ts
// A minimal fake DOM: just what the injected functions touch for one or two fields.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  performPageAction,
  readPageSelection,
  collectInteractiveElements,
} from '../src/background/browser-tools/page-actions';

const field = (attrs: Record<string, string>, value: string, textContent = '') => {
  const el = {
    tagName: 'INPUT',
    value,
    textContent,
    getAttribute: (n: string) => (n === 'value' ? value : (attrs[n] ?? null)),
    hasAttribute: (n: string) => n in attrs,
    setAttribute: () => {},
    removeAttribute: () => {},
    cloneNode: () => ({ textContent, querySelectorAll: () => [] }),
    getBoundingClientRect: () => ({ width: 10, height: 10 }),
    dispatchEvent: () => true,
    focus: () => {},
    click: () => {},
    scrollIntoView: () => {},
  };
  return el;
};

const page = (el: ReturnType<typeof field>) =>
  Object.assign(globalThis, {
    location: { href: 'https://example.com/' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    window: { getSelection: () => ({ toString: () => el.value }) },
    document: {
      title: 't',
      activeElement: el,
      querySelector: () => el,
      querySelectorAll: (s: string) => (s === '[data-mcp-idx]' ? [] : [el]),
    },
  });

const SECRET = 'hunter2';
const secrets: [string, Record<string, string>, string][] = [
  ['password', { type: 'password' }, ''],
  ['shown password', { type: 'text', autocomplete: 'current-password' }, ''],
  ['one-time code', { autocomplete: 'one-time-code' }, ''],
  ['card number', { autocomplete: 'billing cc-number' }, ''],
  ['expiry month', { autocomplete: 'cc-exp-month' }, ''],
  ['secret textarea', { autocomplete: 'new-password' }, SECRET],
];

for (const [name, attrs, text] of secrets) {
  test(`${name}: the value is never returned`, () => {
    const el = field(attrs, SECRET, text);
    page(el);
    const out = [
      collectInteractiveElements(10, '', ''),
      collectInteractiveElements(0, '', '', 0),
      performPageAction('get', 0, null, null, null, 'value', null),
      performPageAction('get', 0, null, null, null, 'text', null),
      performPageAction('get', 0, null, null, null, 'attr', 'value'),
      performPageAction('click', 0, null, null, null, null, null),
      readPageSelection(),
    ];
    assert.doesNotMatch(JSON.stringify(out), /hunter2/);
    assert.equal(collectInteractiveElements(10, '', '').elements[0].label, 'Password field');
  });
}

test('filling a password still works; ordinary fields still read', () => {
  const pw = field({ type: 'password' }, '');
  page(pw);
  assert.ok(performPageAction('fill', 0, null, 'new-value', null, null, null).ok);
  assert.equal(pw.value, 'new-value');
  page(field({ type: 'text' }, 'hello'));
  assert.equal(performPageAction('get', 0, null, null, null, 'value', null).value, 'hello');
  assert.equal(collectInteractiveElements(10, '', '').elements[0].label, 'hello');
});

test('a pressed shortcut says that browser shortcuts do not run', () => {
  page(field({}, ''));
  Object.assign(globalThis, { KeyboardEvent: class {} });
  const press = (key: string, mods: string[]) =>
    performPageAction('press', null, null, key, mods, null, null).note as string;
  assert.match(press('u', ['ctrl']), /browser shortcuts .* do not run/);
  assert.doesNotMatch(press('Tab', ['shift']), /shortcuts/);
});
