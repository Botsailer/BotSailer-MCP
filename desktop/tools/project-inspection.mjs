import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Script } from 'node:vm';
import { z } from 'zod';

const location = z.string().max(512);
export const discovery = {
  search_files: [
    'Find files by glob and optionally grep their text. Returns project paths, line numbers and snippets. Excludes generated folders.',
    {
      path: location.optional(),
      glob: z.string().max(200).optional(),
      query: z.string().min(1).max(500).optional(),
      regex: z.boolean().optional(),
      case_sensitive: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
  ],
  git_changes: [
    'Review local Git status, unstaged diff, staged diff or recent commits. Read-only.',
    {
      view: z.enum(['status', 'diff', 'staged', 'log']),
      path: location.optional(),
    },
  ],
  project_info: [
    'Identify top-level project files, package manager, npm scripts and dependency names. No commands run.',
    {
      path: location.optional(),
    },
  ],
  notebook: [
    'Inspect Jupyter cells and text output, or replace one cell source. Editing clears stale outputs and saves a recovery copy.',
    {
      path: location,
      cell: z.number().int().positive().optional().describe('1-based index'),
      new_source: z.string().max(32000).optional(),
    },
  ],
};

const skip = new Set([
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
export function* walkProjectFiles(project, start, depth = 0) {
  if (depth > 30) return;
  for (const item of fs.readdirSync(project.resolveProjectPath(start), { withFileTypes: true })) {
    if (item.isSymbolicLink()) continue;
    const rel = path.join(start, item.name);
    if (item.isDirectory() && !skip.has(item.name)) yield* walkProjectFiles(project, rel, depth + 1);
    if (item.isFile()) yield rel.split(path.sep).join('/');
  }
}

// Only static code runs in the context. Bound regex evaluation so a pathological pattern cannot hang the helper.
const matchLines = new Script('lines.map(line=>pattern.test(line))');
function searchProjectFiles(project, args) {
  const results = [],
    limit = args.limit ?? 60;
  const deadline = Date.now() + 3500;
  const sensitive = args.case_sensitive;
  const needle = sensitive ? args.query : args.query?.toLowerCase();
  const pattern = args.query && args.regex ? new RegExp(args.query, sensitive ? 'u' : 'iu') : undefined;
  let count = 0;
  for (const file of walkProjectFiles(project, args.path ?? '.')) {
    if (++count > 30000 || Date.now() > deadline) {
      results.push('[Partial search. Narrow the folder or glob.]');
      break;
    }
    if (args.glob && !path.matchesGlob(file, args.glob)) continue;
    if (!args.query) results.push(file);
    else {
      let content;
      try {
        content = project.readTextFile(project.resolveProjectPath(file));
      } catch {
        continue;
      }
      const lines = content.split(/\r?\n/);
      const mask = pattern ? matchLines.runInNewContext({ pattern, lines }, { timeout: 100 }) : null;
      for (let i = 0; i < lines.length && results.length < limit; i++) {
        const line = lines[i];
        if (mask ? mask[i] : (sensitive ? line : line.toLowerCase()).includes(needle))
          results.push(file + ':' + (i + 1) + ': ' + line.slice(0, 320));
      }
    }
    if (results.length >= limit) {
      results.push('[Limit reached]');
      break;
    }
  }
  return results.join('\n') || 'No matches.';
}

function inspectGitChanges(project, args) {
  const common = [
    '--no-pager',
    '--literal-pathspecs',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.hooksPath=NUL',
    '-c',
    'color.ui=false',
  ];
  function run(parts) {
    return execFileSync('git', common.concat(parts), {
      cwd: project.root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    });
  }
  if (
    !fs.existsSync(path.join(project.root, '.git')) ||
    path.relative(project.root, run(['rev-parse', '--show-toplevel']).trim())
  )
    throw Error('Choose a Git repository root.');
  const view = {
    status: ['status', '--short', '--branch'],
    log: ['log', '-15', '--oneline', '--no-show-signature'],
    diff: ['diff', '--no-ext-diff', '--no-textconv'],
    staged: ['diff', '--cached', '--no-ext-diff', '--no-textconv'],
  }[args.view];
  if (args.path) {
    project.resolveProjectPath(args.path, true);
    view.push('--', args.path);
  }
  return run(view) || 'No changes.';
}

export function runInspectionTool(project, name, args) {
  if (name === 'search_files') return searchProjectFiles(project, args);
  if (name === 'git_changes') return inspectGitChanges(project, args);
  const file = project.resolveProjectPath(args.path);
  if (name === 'project_info') {
    const items = fs.readdirSync(file);
    const pkg = items.includes('package.json')
      ? JSON.parse(project.readTextFile(project.resolveProjectPath(path.join(args.path ?? '.', 'package.json'))))
      : {};
    return JSON.stringify(
      {
        files: items.filter(n => !skip.has(n)).slice(0, 120),
        name: pkg.name,
        packageManager: pkg.packageManager,
        scripts: pkg.scripts,
        dependencies: Object.keys(pkg.dependencies ?? {}),
        devDependencies: Object.keys(pkg.devDependencies ?? {}),
      },
      null,
      2,
    );
  }
  if (!file.endsWith('.ipynb')) throw Error('Choose an .ipynb file.');
  const notebook = JSON.parse(project.readTextFile(file));
  const cell = notebook.cells[args.cell - 1];
  const join = part => (Array.isArray(part) ? part.join('') : String(part ?? ''));
  if (args.cell && !cell) throw Error('No such cell.');
  if (args.new_source !== undefined) {
    if (!cell) throw Error('Specify a cell number.');
    cell.source = args.new_source;
    if (cell.cell_type === 'code') {
      cell.outputs = [];
      cell.execution_count = null;
    }
    return (
      'Updated cell ' +
      args.cell +
      '. Recovery ID ' +
      project.replaceTextFile(file, JSON.stringify(notebook, null, 1) + '\n')
    );
  }
  if (!cell)
    return notebook.cells
      .map((c, i) => i + 1 + ' ' + c.cell_type + ' ' + join(c.source).split('\n')[0].slice(0, 120))
      .join('\n');
  return JSON.stringify({
    source: join(cell.source),
    outputs: cell.outputs?.map(o => join(o.text ?? o.data?.['text/plain'] ?? o.evalue)),
  });
}
