import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { z } from 'zod';
import desktopPackage from '../package.json' with { type: 'json' };

const headerValue = z.union([z.string(), z.number(), z.boolean()]);
export const httpTools = {
  http_request: [
    'Send an HTTP request from this PC with any method, headers and body, like Postman, axios or curl. Returns the status, all response headers and the body. Works with localhost and has no browser CORS limits. HTTP errors such as 404 are returned as normal results.',
    {
      url: z.string().min(1).max(16000).describe('Full http:// or https:// address including any query string.'),
      method: z
        .string()
        .regex(/^[A-Za-z][A-Za-z-]{0,30}$/)
        .optional()
        .describe('GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS or a custom method. Default GET.'),
      headers: z
        .record(z.string(), z.union([headerValue, z.array(headerValue)]))
        .optional()
        .describe('Object of any request headers, including Host, Cookie, Origin, Referer and User-Agent.'),
      body: z
        .any()
        .optional()
        .describe('Request body. Text is sent as is. An object or array is sent as JSON. Set Content-Type for others.'),
      follow_redirects: z.boolean().optional().describe('Default true, up to 10.'),
      insecure: z.boolean().optional().describe('Accept invalid or self-signed TLS certificates. Default false.'),
      timeout_seconds: z.number().min(1).max(25).optional(),
    },
  ],
};

const downloadLimit = 4 * 1024 * 1024;
const displayLimit = 24000;

function exchange(url, { method, headers, body, insecure, signal }) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    // A fresh connection per request. Never reuse one that was opened with other TLS settings.
    const request = client.request(url, { method, headers, signal, agent: false, rejectUnauthorized: !insecure });
    request.on('error', reject);
    // Upgrades and CONNECT hand off the socket without a normal response body or end event.
    const handshake = (response, socket) => {
      socket.destroy();
      resolve({ response, body: Buffer.alloc(0), truncated: false });
    };
    request.once('upgrade', handshake);
    request.once('connect', handshake);
    request.on('response', response => {
      const chunks = [];
      let size = 0;
      const finish = truncated => resolve({ response, body: Buffer.concat(chunks), truncated });
      response.on('data', chunk => {
        chunks.push(chunk);
        size += chunk.length;
        if (size > downloadLimit) {
          finish(true);
          response.destroy();
        }
      });
      response.on('end', () => finish(false));
      response.on('error', reject);
    });
    request.end(body);
  });
}

function decodeBody({ response, body, truncated }) {
  const options = {
    maxOutputLength: downloadLimit * 4,
    // Show the readable part of a response that was cut off at the download limit.
    ...(truncated && { finishFlush: zlib.constants.Z_SYNC_FLUSH }),
  };
  const encodings = String(response.headers['content-encoding'] ?? '')
    .toLowerCase()
    .split(',')
    .map(value => value.trim())
    .filter(value => value && value !== 'identity');
  for (const encoding of encodings.reverse()) {
    if (!body.length) break;
    if (encoding === 'gzip' || encoding === 'x-gzip') body = zlib.gunzipSync(body, options);
    else if (encoding === 'deflate')
      body = (body[0] & 15) === 8 ? zlib.inflateSync(body, options) : zlib.inflateRawSync(body, options);
    else if (encoding === 'br') body = zlib.brotliDecompressSync(body, { maxOutputLength: options.maxOutputLength });
    else if (encoding === 'zstd') body = zlib.zstdDecompressSync(body, { maxOutputLength: options.maxOutputLength });
    else throw Error('unsupported encoding ' + encoding);
  }
  return body;
}

function describeBody(result) {
  if (!result.body.length) return '(empty body)';
  let bytes;
  try {
    bytes = decodeBody(result);
  } catch (error) {
    return '[Could not decompress ' + result.body.length + ' bytes: ' + (error.code || error.message) + ']';
  }
  const type = String(result.response.headers['content-type'] ?? '');
  if (/^(image|audio|video|font)\/(?!svg)/i.test(type) || bytes.subarray(0, 8000).includes(0))
    return '[Binary body, ' + bytes.length + ' bytes, not shown. Use run_terminal with curl.exe to save it.]';
  let decoder;
  try {
    decoder = new TextDecoder(/charset="?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8');
  } catch {
    decoder = new TextDecoder();
  }
  const text = decoder.decode(bytes);
  if (text.length <= displayLimit && !result.truncated) return text;
  return text.slice(0, displayLimit) + '\n[Body truncated. Use run_terminal with curl.exe to save all of it.]';
}

export async function sendHttpRequest(args, signal, availableMs) {
  let url = new URL(args.url);
  let method = (args.method ?? 'GET').toUpperCase();
  let body;
  if (args.body !== undefined && args.body !== null)
    body = Buffer.from(typeof args.body === 'string' ? args.body : JSON.stringify(args.body));

  const headers = new Map();
  for (const [name, value] of Object.entries(args.headers ?? {}))
    headers.set(name.toLowerCase(), [name, Array.isArray(value) ? value.map(String) : String(value)]);
  const setDefault = (name, value) => {
    if (!headers.has(name.toLowerCase())) headers.set(name.toLowerCase(), [name, value]);
  };
  setDefault('User-Agent', 'BotSailer/' + desktopPackage.version);
  setDefault('Accept', '*/*');
  if (body) {
    setDefault('Content-Length', String(body.length));
    if (typeof args.body !== 'string') setDefault('Content-Type', 'application/json');
  }

  const timeoutMs = Math.min((args.timeout_seconds ?? 25) * 1000, Math.max(availableMs, 1000));
  const timeout = AbortSignal.timeout(timeoutMs);
  const started = Date.now();
  const redirects = [];
  let result;
  try {
    for (;;) {
      if (!['http:', 'https:'].includes(url.protocol)) throw Error('Only http and https addresses are supported.');
      result = await exchange(url, {
        method,
        headers: Object.fromEntries(headers.values()),
        body,
        insecure: args.insecure,
        signal: AbortSignal.any([signal, timeout]),
      });
      const { statusCode, headers: received } = result.response;
      if (args.follow_redirects === false || ![301, 302, 303, 307, 308].includes(statusCode) || !received.location)
        break;
      if (redirects.length === 10) throw Error('Stopped after 10 redirects.');
      const next = new URL(received.location, url);
      if (statusCode === 303 ? method !== 'HEAD' : statusCode < 303 && method === 'POST') {
        method = 'GET';
        body = undefined;
        for (const name of [...headers.keys()]) if (name.startsWith('content-')) headers.delete(name);
      }
      // Do not hand credentials to another site.
      if (next.origin !== url.origin)
        for (const name of ['authorization', 'cookie', 'proxy-authorization', 'host']) headers.delete(name);
      redirects.push(statusCode + ' to ' + next.href);
      url = next;
    }
  } catch (error) {
    if (timeout.aborted) throw Error('No complete response within ' + Math.round(timeoutMs / 1000) + ' seconds.');
    throw Error('Request failed. ' + [error.code, error.message].filter(Boolean).join(' '));
  }

  const { response } = result;
  const lines = [
    'HTTP ' + response.statusCode + ' ' + response.statusMessage,
    method + ' ' + url.href + ' (' + (Date.now() - started) + ' ms, ' + result.body.length + ' bytes)',
    ...redirects.map(step => 'Redirected ' + step),
    '',
  ];
  // Raw headers keep repeated values such as Set-Cookie apart.
  for (let i = 0; i < response.rawHeaders.length; i += 2)
    lines.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
  return [...lines, '', describeBody(result)].join('\n');
}
