// The single EXE carries the browser extension. Browsers load an unpacked extension from a folder and keep
// reading that folder, so it always goes to the same place and only changed files are written.
import fs from 'node:fs';
import path from 'node:path';
import sea from 'node:sea';

export const assetPrefix = 'extension/';

/** The files of a Chromium build in dist, as [name with forward slashes, full path]. */
export function listExtensionFiles(dist, version) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
  } catch {
    throw Error('The EXE includes the browser extension. Run "pnpm build" first.');
  }
  if (!manifest.background?.service_worker) throw Error('dist holds the Firefox build. Run "pnpm build" first.');
  if (manifest.version !== version)
    throw Error(`dist holds version ${manifest.version}, not ${version}. Run "pnpm build" first.`);
  return fs
    .readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name))
    .map(file => [path.relative(dist, file).replaceAll('\\', '/'), file]);
}

/** Make folder hold exactly these files. files maps a name to its bytes. */
export function syncFolder(folder, files) {
  const names = [...files.keys()];
  // The manifest goes last: the extension compares its version to learn that an update is complete.
  names.sort((a, b) => Number(a === 'manifest.json') - Number(b === 'manifest.json'));
  for (const name of names) {
    const file = path.join(folder, name);
    const bytes = files.get(name);
    if (fs.existsSync(file) && fs.readFileSync(file).equals(bytes)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (!files.has(path.relative(folder, file).replaceAll('\\', '/'))) fs.rmSync(file, { force: true });
  }
}

/** Returns the folder to load in the browser. From source that is the build in dist. */
export function prepareExtension(dataFolder) {
  if (!sea.isSea()) {
    const dist = path.resolve(import.meta.dirname, '../dist');
    return fs.existsSync(path.join(dist, 'manifest.json')) ? dist : undefined;
  }
  const folder = path.join(dataFolder, 'Extension');
  const keys = sea.getAssetKeys().filter(key => key.startsWith(assetPrefix));
  syncFolder(folder, new Map(keys.map(key => [key.slice(assetPrefix.length), Buffer.from(sea.getRawAsset(key))])));
  return folder;
}
