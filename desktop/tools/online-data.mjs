// Market prices and news from public sources that need no account or key.
import { z } from 'zod';
import desktopPackage from '../package.json' with { type: 'json' };

const ranges = ['1d', '5d', '1mo', '3mo', '6mo', 'ytd', '1y', '2y', '5y', '10y', 'max'];
const intervals = ['1m', '5m', '15m', '30m', '1h', '1d', '1wk', '1mo'];
const defaultInterval = { '1d': '5m', '5d': '30m', '2y': '1wk', '5y': '1wk', '10y': '1mo', max: '1mo' };

export const onlineTools = {
  market_data: [
    'Get current prices and price history of stocks, ETFs, indexes, currencies and crypto worldwide. Prices come from Yahoo Finance and can be delayed. No options chains.',
    {
      symbols: z
        .array(z.string().regex(/^[A-Za-z0-9.^=&-]{1,20}$/, 'Use a Yahoo Finance symbol.'))
        .min(1)
        .max(10)
        .optional()
        .describe('Yahoo Finance symbols, such as AAPL, SPY, RELIANCE.NS, ^GSPC, EURUSD=X or BTC-USD.'),
      find: z.string().min(1).max(100).optional().describe('Find the symbol of a company or fund by name.'),
      range: z.enum(ranges).optional().describe('Also return the price history of this period.'),
      interval: z.enum(intervals).optional().describe('Step of the history. Chosen to fit the range by default.'),
    },
  ],
  news_feed: [
    'Get current news as a list with title, source, time and link. Search by topic, or read any RSS or Atom feed. Open a link to read the article.',
    {
      query: z.string().min(1).max(200).optional().describe('Topic to search in Google News. Omit for top stories.'),
      feed_url: z.string().url().max(2000).optional().describe('Address of an RSS or Atom feed to read instead.'),
      days: z.number().int().min(1).max(365).optional().describe('Only news from the last days, for a search.'),
      country: z
        .string()
        .regex(/^[A-Za-z]{2}$/)
        .optional()
        .describe('Two-letter country, such as IN. Default US.'),
      language: z
        .string()
        .regex(/^[A-Za-z]{2}$/)
        .optional()
        .describe('Two-letter language, such as hi. Default en.'),
      limit: z.number().int().min(1).max(50).optional().describe('Default 15.'),
    },
  ],
};

async function download(url, signal) {
  if (!/^https?:$/.test(new URL(url).protocol)) throw Error('Only http and https addresses are supported.');
  const host = new URL(url).hostname;
  try {
    const response = await fetch(url, { signal, headers: { 'User-Agent': 'BotSailer/' + desktopPackage.version } });
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      chunks.push(chunk);
      if ((size += chunk.length) > 8 << 20) throw Error('the answer is too large');
    }
    return { status: response.status, text: Buffer.concat(chunks).toString('utf8') };
  } catch (error) {
    if (signal.aborted) throw Error('No answer from ' + host + ' in time.');
    throw Error('Could not reach ' + host + ': ' + (error.cause?.code ?? error.message) + '.');
  }
}

function readJson({ status, text }) {
  if (status === 429) throw Error('Yahoo Finance is limiting requests from this PC. Try again in a few minutes.');
  try {
    return JSON.parse(text);
  } catch {
    throw Error('Yahoo Finance answered with HTTP ' + status + '.');
  }
}

const number = (value, digits = 2) =>
  typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: digits, useGrouping: false }) : '';

/** Exchange time, because a trading day belongs to the exchange and not to this PC. */
const localTime = (seconds, offset, withTime) =>
  new Date((seconds + offset) * 1000)
    .toISOString()
    .slice(0, withTime ? 16 : 10)
    .replace('T', ' ');

async function readSymbol(symbol, { range, interval }, signal) {
  const step = interval ?? (range && defaultInterval[range]) ?? '1d';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range ?? '1d'}&interval=${step}`;
  const { chart } = readJson(await download(url, signal));
  const data = chart?.result?.[0];
  if (!data) throw Error(chart?.error?.description ?? 'No data.');
  const { meta } = data;
  const digits = Math.max(2, meta.priceHint ?? 2);
  const change = meta.regularMarketChangePercent;
  const facts = [
    change !== undefined && (change > 0 ? '+' : '') + number(change) + '%',
    meta.regularMarketDayLow &&
      `day ${number(meta.regularMarketDayLow, digits)}-${number(meta.regularMarketDayHigh, digits)}`,
    meta.fiftyTwoWeekLow && `52 weeks ${number(meta.fiftyTwoWeekLow, digits)}-${number(meta.fiftyTwoWeekHigh, digits)}`,
    meta.regularMarketVolume && 'volume ' + number(meta.regularMarketVolume),
  ].filter(Boolean);
  const lines = [
    `${meta.symbol} ${meta.longName ?? meta.shortName ?? ''} (${meta.fullExchangeName ?? meta.exchangeName}, ${meta.instrumentType})`,
    `${number(meta.regularMarketPrice, digits)} ${meta.currency ?? ''} ${facts.join(', ')}`,
    `Last trade ${localTime(meta.regularMarketTime, meta.gmtoffset, true)} ${meta.timezone}`,
  ];
  if (range) {
    const quote = data.indicators?.quote?.[0] ?? {};
    const rows = (data.timestamp ?? [])
      .map((time, i) => [time, ...['open', 'high', 'low', 'close'].map(key => quote[key]?.[i]), quote.volume?.[i]])
      .filter(row => typeof row[4] === 'number');
    const shown = rows.slice(-300);
    lines.push(
      `History, ${range} in steps of ${step}, ${meta.exchangeTimezoneName}` +
        (shown.length < rows.length ? `, last ${shown.length} of ${rows.length} rows` : ''),
      'time,open,high,low,close,volume',
      ...shown.map(([time, ...values]) =>
        [
          localTime(time, meta.gmtoffset, /[mh]$/.test(step)),
          ...values.slice(0, 4).map(value => number(value, digits)),
          number(values[4]),
        ].join(','),
      ),
    );
  }
  return lines.join('\n');
}

async function readMarket(args, signal) {
  if (!args.symbols && !args.find) throw Error('Give symbols, or find to look one up.');
  const parts = [];
  if (args.find) {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(args.find)}&quotesCount=10&newsCount=0`;
    const { quotes = [] } = readJson(await download(url, signal));
    const found = quotes.filter(item => item.symbol);
    parts.push(
      found.length
        ? found
            .map(q => `${q.symbol} - ${q.longname ?? q.shortname ?? ''} (${q.exchDisp ?? ''}, ${q.typeDisp ?? ''})`)
            .join('\n')
        : 'No symbol found for "' + args.find + '".',
    );
  }
  let failed = 0;
  parts.push(
    ...(await Promise.all(
      (args.symbols ?? []).map(symbol =>
        readSymbol(symbol, args, signal).catch(error => {
          failed++;
          return symbol + ': ' + error.message;
        }),
      ),
    )),
  );
  if (args.symbols && failed === args.symbols.length) throw Error(parts.join('\n'));
  return parts.join('\n\n');
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = text =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, code) => {
    if (code[0] !== '#') return entities[code.toLowerCase()] ?? all;
    const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : +code.slice(1);
    return point <= 0x10ffff ? String.fromCodePoint(point) : all;
  });
function field(item, ...names) {
  for (const name of names) {
    const found = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(item)?.[1];
    if (!found) continue;
    const raw = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(found)?.[1] ?? decode(found);
    const text = decode(raw.replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    if (text) return text;
  }
  return '';
}

async function readNews(args, signal) {
  const country = (args.country ?? 'US').toUpperCase();
  const language = (args.language ?? 'en').toLowerCase();
  const place = `hl=${language}-${country}&gl=${country}&ceid=${country}:${language}`;
  const search = args.query && encodeURIComponent(args.query + (args.days ? ` when:${args.days}d` : ''));
  const url = args.feed_url ?? `https://news.google.com/rss${search ? '/search?q=' + search + '&' : '?'}${place}`;
  const { status, text } = await download(url, signal);
  if (status >= 400) throw Error(new URL(url).hostname + ' answered with HTTP ' + status + '.');
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(text)) throw Error('That address is not an RSS or Atom feed.');
  const items = [...text.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].map(([item]) => {
    const date = new Date(field(item, 'pubDate', 'published', 'updated', 'dc:date'));
    const link =
      field(item, 'link') ||
      decode(
        /<link(?=[^>]*rel="alternate")[^>]*href="([^"]+)"/i.exec(item)?.[1] ??
          /<link[^>]*href="([^"]+)"/i.exec(item)?.[1] ??
          '',
      );
    const source = field(item, 'source');
    const title = field(item, 'title');
    // Google repeats the source at the end of the title, and only the title in the summary.
    const summary = source ? '' : field(item, 'description', 'summary').slice(0, 200);
    return { date, link, source, title, summary };
  });
  if (!items.length) return 'No news found.';
  items.sort((a, b) => (b.date.getTime() || 0) - (a.date.getTime() || 0));
  return items
    .slice(0, args.limit ?? 15)
    .map(({ date, link, source, title, summary }) =>
      [
        '- ' + (source && title.endsWith(' - ' + source) ? title.slice(0, -source.length - 3) : title),
        '  ' +
          [source, isNaN(date) ? '' : date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC']
            .filter(Boolean)
            .join(', '),
        summary && '  ' + summary,
        '  ' + link,
      ]
        .filter(line => line && line.trim())
        .join('\n'),
    )
    .join('\n');
}

export function runOnlineTool(name, args, signal, availableMs) {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(Math.min(20000, Math.max(availableMs, 1000)))]);
  return name === 'market_data' ? readMarket(args, limited) : readNews(args, limited);
}
