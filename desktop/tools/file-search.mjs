import fs from 'node:fs';
import path from 'node:path';
import { Script, createContext } from 'node:vm';
import { z } from 'zod';
import { runGit } from './git.mjs';

export const searchTools = {
  search_files: [
    'Search file contents by text or regex, or find files by glob, with line numbers. Skips files ignored by Git.',
    {
      query: z.string().min(1).max(2000).optional().describe('Text to find. Omit to list files that match glob.'),
      regex: z
        .boolean()
        .optional()
        .describe('Treat query as a regular expression, tested per line. Use a|b for several words.'),
      case_sensitive: z.boolean().optional(),
      path: z.string().max(512).optional().describe('Folder or single file to search. Default is the project.'),
      glob: z
        .string()
        .max(200)
        .optional()
        .describe('Such as *.ts or src/**/*.{ts,tsx}. Without a slash it matches at any depth.'),
      exclude: z.string().max(200).optional().describe('Glob of files to leave out.'),
      context: z.number().int().min(0).max(10).optional().describe('Lines to show around each match.'),
      files_only: z.boolean().optional().describe('Return only file names and match counts.'),
      include_ignored: z.boolean().optional().describe('Also search ignored folders such as node_modules. Slower.'),
      limit: z.number().int().min(1).max(200).optional().describe('Default 60 matches, or 200 files.'),
    },
  ],
};

export const skip = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'build',
  'dist',
  'coverage',
  '.turbo',
  '.next',
  '.venv',
  'vendor',
  'target',
]);

export function* walkProjectFiles(project, start, { ignored = false, depth = 0 } = {}) {
  if (depth > 30) return;
  let entries;
  try {
    entries = fs.readdirSync(project.resolveProjectPath(start), { withFileTypes: true });
  } catch (error) {
    if (!depth) throw error;
    return; // One locked folder must not end the search.
  }
  for (const item of entries) {
    if (item.isSymbolicLink()) continue;
    const rel = path.join(start, item.name);
    if (item.isDirectory() && (ignored ? item.name !== '.git' : !skip.has(item.name)))
      yield* walkProjectFiles(project, rel, { ignored, depth: depth + 1 });
    if (item.isFile()) yield rel.split(path.sep).join('/');
  }
}

/** Git answers from its index and applies .gitignore. Other folders are walked. */
export function listProjectFiles(project, start = '.', ignored = false) {
  if (!ignored && !path.isAbsolute(start) && fs.existsSync(path.join(project.root, '.git'))) {
    try {
      const found = runGit(project.root, ['ls-files', '-z', '-co', '--exclude-standard', '--', start]);
      // Installed packages are never the project's own code, even without a .gitignore.
      const installed = /(^|\/)(node_modules|\.venv)(\/|$)/;
      const inside = installed.test(start);
      return new Set(found.split('\0').filter(file => file && (inside || !installed.test(file))));
    } catch {
      // Not usable as a repository. Walk it instead.
    }
  }
  return walkProjectFiles(project, start, { ignored });
}

// Decoded files, most recently used last. An entry is valid while the size and time on disk are unchanged.
const cache = new Map();
const cacheLimit = 64 * 1024 * 1024;
let cached = 0;
function readCached(project, file) {
  const target = project.resolveProjectPath(file);
  const { mtimeMs, size } = fs.statSync(target);
  let entry = cache.get(target);
  if (entry) {
    cache.delete(target);
    cached -= entry.text.length;
  }
  if (entry?.mtimeMs !== mtimeMs || entry.size !== size) {
    let text = '';
    try {
      text = project.readTextFile(target);
    } catch {
      // Binary, too large or unreadable: remember it as empty.
    }
    entry = { mtimeMs, size, text };
  }
  cache.set(target, entry);
  cached += entry.text.length;
  for (const [key, old] of cache) {
    if (cached <= cacheLimit) break;
    cache.delete(key);
    cached -= old.text.length;
  }
  return entry.text;
}

// Only static code runs in the context. Bound regex evaluation so a pathological pattern cannot hang the helper.
const matchLines = new Script('lines.map(line => pattern.test(line))');
function regexMatcher(query, sensitive) {
  let pattern;
  try {
    pattern = new RegExp(query, sensitive ? 'u' : 'iu');
  } catch {
    pattern = new RegExp(query, sensitive ? '' : 'i'); // allows escapes such as \- that the strict mode rejects
  }
  const context = createContext({ pattern, lines: [] });
  return text => {
    context.lines = text.split(/\r?\n/);
    let mask;
    try {
      mask = matchLines.runInContext(context, { timeout: 250 });
    } catch (error) {
      if (error.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw error;
      throw Error('This regular expression is too slow. Simplify it.');
    }
    return context.lines.flatMap((_, i) => (mask[i] ? [i] : []));
  };
}
function textMatcher(query, sensitive) {
  const fold = value => (sensitive ? value : value.toLowerCase());
  const needle = fold(query.replace(/\r\n/g, '\n'));
  return text => {
    let content = fold(text);
    if (needle.includes('\n')) content = content.replace(/\r\n/g, '\n');
    const found = [];
    let line = 0;
    let counted = 0;
    for (let at = content.indexOf(needle); at >= 0; at = content.indexOf(needle, at)) {
      for (let nl = content.indexOf('\n', counted); nl >= 0 && nl < at; nl = content.indexOf('\n', counted)) {
        line++;
        counted = nl + 1;
      }
      found.push(line);
      const next = content.indexOf('\n', at); // one result per line
      if (next < 0) break;
      at = Math.max(next + 1, at + needle.length);
    }
    return found;
  };
}

const anyDepth = glob => (glob.includes('/') ? glob.replace(/^\.?\//, '') : '**/' + glob);

function formatMatches(file, lines, matches, context) {
  if (!context) return matches.map(i => file + ':' + (i + 1) + ': ' + lines[i].slice(0, 320));
  const out = [file];
  let shown = -1;
  for (const [n, i] of matches.entries()) {
    const from = Math.max(i - context, shown + 1, 0);
    const to = Math.min(i + context, lines.length - 1);
    if (n && from > shown + 1) out.push('  ...');
    for (let k = from; k <= to; k++) out.push((k === i ? '> ' : '  ') + (k + 1) + ' | ' + lines[k].slice(0, 320));
    shown = Math.max(shown, to);
  }
  return out;
}

export function searchProjectFiles(project, args) {
  const start = /^[a-z]:[\\/]+$/i.test(args.path)
    ? args.path
    : args.path?.replace(/\\/g, '/').replace(/\/+$/, '') || '.';
  const single = fs.statSync(project.resolveProjectPath(start)).isFile();
  const glob = args.glob && anyDepth(args.glob);
  const exclude = args.exclude && anyDepth(args.exclude);
  const listing = !args.query || args.files_only;
  const limit = args.limit ?? (listing ? 200 : 60);
  const find = args.query && (args.regex ? regexMatcher : textMatcher)(args.query, args.case_sensitive);
  const deadline = Date.now() + 10000;
  const out = [];
  let searched = 0;
  let matched = 0;
  let shown = 0;
  let stopped = '';
  for (const file of single ? [start] : listProjectFiles(project, start, args.include_ignored)) {
    if (Date.now() > deadline) {
      stopped = 'Stopped after 10 seconds. Narrow the folder or glob.';
      break;
    }
    if ((glob && !path.matchesGlob(file, glob)) || (exclude && path.matchesGlob(file, exclude))) continue;
    if (shown >= limit) {
      stopped = 'Limit reached. Narrow the search or raise limit.';
      break;
    }
    if (!find) {
      if (!single && !fs.existsSync(path.resolve(project.root, file))) continue; // deleted but still in the index
      out.push(file);
      matched++;
      shown++;
      continue;
    }
    let text;
    try {
      text = readCached(project, file);
    } catch {
      continue;
    }
    searched++;
    const matches = find(text);
    if (!matches.length) continue;
    matched++;
    if (args.files_only) {
      out.push(file + ' (' + matches.length + ')');
      shown++;
      continue;
    }
    // One generated file must not use up the whole answer.
    const part = matches.slice(0, single ? limit : Math.min(limit - shown, 25));
    out.push(...formatMatches(file, text.split(/\r?\n/), part, args.context));
    if (part.length < matches.length) out.push('[' + (matches.length - part.length) + ' more in ' + file + ']');
    shown += part.length;
  }
  if (!out.length)
    return 'No matches.' + (find ? ' Searched ' + searched + ' files.' : '') + (stopped ? ' ' + stopped : '');
  const summary = args.files_only || !find ? matched + ' files' : shown + ' matches in ' + matched + ' files';
  return [
    ...out,
    '[' + summary + (find ? ', ' + searched + ' searched' : '') + (stopped ? '. ' + stopped : '') + ']',
  ].join('\n');
}
