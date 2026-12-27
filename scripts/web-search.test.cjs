const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { buildSync } = require('esbuild');

test('web_search extracts titles and snippets, checks the query, filters unsafe links, deduplicates and caps results', async t => {
  const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const script = buildSync({
    entryPoints: ['chrome-extension/src/background/browser-tools/bing-search.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'search',
    write: false,
  }).outputFiles[0].text;
  const encoded = Buffer.from('https://example.org/page').toString('base64url');
  const card = url => '<li class="b_algo"><h2><a href="' + url + '">Example</a></h2><p>Snippet</p></li>';
  await page.route('**/*', route =>
    route.fulfill({
      contentType: 'text/html',
      body:
        '<ol id="b_results">' +
        [
          'javascript:void(0)',
          'https://www.bing.com/ck/a?u=a1' + encoded,
          'https://example.org/page',
          'https://example.net/',
          'https://example.com/',
        ]
          .map(card)
          .join('') +
        '</ol>',
    }),
  );
  for (const host of ['www.bing.com', 'example.org']) {
    await page.goto('https://' + host + '/search?q=TypeScript+JSX');
    await page.addScriptTag({ content: script });
    const url = await page.evaluate(() => search.buildBingSearchUrl('C++ & JSX', 'en-US').href);
    assert.equal(url, 'https://www.bing.com/search?setlang=en-US&cc=US&q=C%2B%2B+%26+JSX');
    assert.deepEqual(await page.evaluate(() => search.extractBingResults('another query', 2)), []);
    const results = await page.evaluate(() => search.extractBingResults('TypeScript JSX', 2));
    assert.deepEqual(
      results,
      host === 'www.bing.com'
        ? ['https://example.org/page', 'https://example.net/'].map(url => ({
            url,
            title: 'Example',
            snippet: 'Snippet',
          }))
        : [],
    );
  }
});
