import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildWindow } from './build-window.mjs';
import { assetPrefix, listExtensionFiles } from './bundled-extension.mjs';
import { runnerAsset } from './tools/python.mjs';
import { version } from './updates.mjs';

if (process.platform !== 'win32') throw Error('Build the Windows executable on Windows with Node 25.5+.');
const folder = resolve(import.meta.dirname, '../build');
const extension = listExtensionFiles(resolve(import.meta.dirname, '../dist'), version);
const windowProgram = buildWindow(folder);
const main = resolve(folder, 'BotSailer.cjs');
// Pass another file name to build while the helper is running.
const output = resolve(folder, process.argv[2] ?? 'BotSailer.exe');
const libDir = dirname(createRequire(import.meta.url).resolve('typescript'));
const libraries = Object.fromEntries(
  readdirSync(libDir)
    .filter(name => /^lib.*\.d\.ts$/.test(name))
    .map(name => [name, readFileSync(resolve(libDir, name), 'utf8')]),
);
await build({
  define: {
    BOTSAILER_TYPES: JSON.stringify(libraries),
    'import.meta.dirname': '""',
    'process.env.BOTSAILER_RELEASES': JSON.stringify(process.env.BOTSAILER_RELEASES ?? ''),
  },
  entryPoints: [resolve(import.meta.dirname, 'windows-launcher.mjs')],
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: main,
  bundle: true,
  legalComments: 'inline',
});
// Prepare a copy of Node before the program goes in. Changing the icon afterwards would leave a second copy of it.
const base = resolve(folder, 'node-base.exe');
const node = readFileSync(process.execPath);
const header = node.readUInt32LE(0x3c);
const subsystem = header + 24 + 68;
if (node.toString('latin1', header, header + 4) !== 'PE\0\0' || node.readUInt16LE(subsystem) !== 3)
  throw Error('Unexpected executable format.');
// Node is a console program, so Windows would open a black console next to the BotSailer window.
node.writeUInt16LE(2, subsystem);
writeFileSync(base, node);
const setIcon = resolve(import.meta.dirname, 'window/set-icon.ps1');
execFileSync(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', setIcon, base, resolve(folder, 'BotSailer.ico')],
  { stdio: 'inherit' },
);

const config = resolve(folder, 'sea-config.json');
writeFileSync(
  config,
  JSON.stringify({
    main,
    output,
    executable: base,
    disableExperimentalSEAWarning: true,
    assets: {
      'BotSailerWindow.exe': windowProgram,
      [runnerAsset]: resolve(import.meta.dirname, 'tools', runnerAsset),
      ...Object.fromEntries(extension.map(([name, file]) => [assetPrefix + name, file])),
    },
  }),
);
execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' });
for (const file of [base, main, config, resolve(folder, 'BotSailer.ico')]) rmSync(file);
console.log(output);
