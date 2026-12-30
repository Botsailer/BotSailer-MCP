// Looks for a newer release on GitHub and replaces the running EXE with it when the user asks.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import desktopPackage from './package.json' with { type: 'json' };

export const version = desktopPackage.version;
export const releasePage = 'https://github.com/Botsailer/BotSailer-MCP/releases/latest';
// Tests point this to a local server. The build puts the value into the EXE, so it cannot be changed later.
const latestRelease =
  process.env.BOTSAILER_RELEASES || 'https://api.github.com/repos/Botsailer/BotSailer-MCP/releases/latest';

export function isNewer(candidate, current) {
  const [a, b] = [candidate, current].map(text => text.split('.').map(Number));
  const at = a.findIndex((part, i) => part !== b[i]);
  return at >= 0 && a[at] > b[at];
}

/** The newest release as { version, exe, sums }, or undefined when this version is the newest. */
export async function findUpdate({ url = latestRelease, current = version } = {}) {
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BotSailer' },
    signal: AbortSignal.timeout(15000),
  });
  // GitHub answers 404 while the project has no release.
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error('GitHub answered ' + response.status);
  const release = await response.json();
  const latest = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
  if (!latest || !isNewer(latest, current)) return undefined;
  const link = name => release.assets?.find(asset => asset.name === name)?.browser_download_url;
  return { version: latest, exe: link('BotSailer.exe'), sums: link('SHA256SUMS.txt') };
}

/**
 * Download the release next to exe, check it and put it in place. Windows lets a running program be renamed,
 * but not overwritten, so the old one stays as "<exe>.old" until the next start.
 */
export async function installUpdate(update, exe, onProgress) {
  if (!update.exe || !update.sums) throw Error('The release has no EXE with a checksum.');
  const signal = AbortSignal.timeout(15 * 60000);
  const get = async url => {
    const response = await fetch(url, { signal });
    if (!response.ok) throw Error('The download answered ' + response.status);
    return response;
  };
  const expected = /^([0-9a-f]{64})\s+\*?BotSailer\.exe\s*$/im.exec(await (await get(update.sums)).text())?.[1];
  if (!expected) throw Error('The release has no checksum for the EXE.');
  const [fresh, old] = [exe + '.new', exe + '.old'];
  try {
    const download = await get(update.exe);
    const total = Number(download.headers.get('content-length'));
    const hash = createHash('sha256');
    let received = 0;
    await pipeline(
      Readable.fromWeb(download.body),
      async function* (chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          received += chunk.length;
          if (total) onProgress?.(Math.floor((received / total) * 100));
          yield chunk;
        }
      },
      fs.createWriteStream(fresh),
    );
    if (hash.digest('hex') !== expected.toLowerCase()) throw Error('The download does not match its checksum.');
    fs.rmSync(old, { force: true });
    fs.renameSync(exe, old);
    try {
      fs.renameSync(fresh, exe);
    } catch (error) {
      fs.renameSync(old, exe);
      throw error;
    }
  } finally {
    fs.rmSync(fresh, { force: true });
  }
}

/** The previous version may still be closing, so this keeps trying for a few seconds. */
export const removeOldVersion = exe =>
  fs.promises.rm(exe + '.old', { force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {});
