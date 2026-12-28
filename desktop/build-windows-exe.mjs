import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

if (process.platform !== 'win32') throw Error('Build the Windows executable on Windows with Node 25.5+.');
const folder = resolve(import.meta.dirname, '../build');
mkdirSync(folder, { recursive: true });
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
  define: { BOTSAILER_TYPES: JSON.stringify(libraries) },
  entryPoints: [resolve(import.meta.dirname, 'windows-launcher.mjs')],
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: main,
  bundle: true,
  legalComments: 'inline',
});
const config = resolve(folder, 'sea-config.json');
writeFileSync(config, JSON.stringify({ main, output, disableExperimentalSEAWarning: true }));
execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' });
console.log(output);
