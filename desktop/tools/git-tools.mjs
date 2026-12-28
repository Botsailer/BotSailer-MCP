import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { runGit } from './git.mjs';

const location = z.string().min(1).max(512);
const commitRef = z
  .string()
  .regex(/^[\w@][\w./@{}^~+-]{0,199}$/, 'Use a commit ID, branch, tag or HEAD~1.')
  .optional();

export const gitTools = {
  git_changes: [
    'Review Git changes: status, unstaged diff, staged diff, recent commits (log) or one commit (show). Check your own edits with view diff. Read-only.',
    {
      view: z.enum(['status', 'diff', 'staged', 'log', 'show']),
      path: location.optional().describe('Limit to one file or folder.'),
      commit: commitRef.describe(
        'show: the commit, default HEAD. diff: compare the files on disk with it, so HEAD includes staged changes. log: start there.',
      ),
      summary: z.boolean().optional().describe('Only list changed files with line counts.'),
    },
  ],
  git_restore: [
    "Put files or folders back to how they were in a Git commit. This also drops the user's own uncommitted edits in them, so check git_changes first. To take back only your edits use undo_changes. Every file is backed up and can be undone. Commits, branches, staged changes and new files stay as they are.",
    {
      paths: z.array(location).min(1).max(50),
      commit: commitRef.describe('Default HEAD, the last commit.'),
    },
  ],
};

const fileLimit = 100;
const firstLine = text => text.trim().split(/\r?\n/)[0];

/** Runs Git at the project root and reports what Git said, not the whole command. */
export function gitAt(project) {
  const run = (args, options) => {
    try {
      return runGit(project.root, args, options);
    } catch (error) {
      if (/on PATH/.test(error.message)) throw Error('Git is not installed.');
      throw Error(firstLine(String(error.stderr ?? '')) || 'Git did not finish. Limit the request to one path.');
    }
  };
  if (
    !fs.existsSync(path.join(project.root, '.git')) ||
    path.relative(project.root, run(['rev-parse', '--show-toplevel']).trim())
  )
    throw Error('Choose a Git repository root.');
  return run;
}

function resolveCommit(run, commit = 'HEAD') {
  try {
    return run(['rev-parse', '--verify', '--quiet', '--end-of-options', commit + '^{commit}']).trim();
  } catch {
    throw Error('No such commit: ' + commit + '. Use git_changes with view log to list commits.');
  }
}

function inspectChanges(project, { view, path: file, commit, summary }) {
  const run = gitAt(project);
  if (file && file !== '.') project.resolveProjectPath(file, true);
  const only = file ? ['--', file] : [];
  const diff = ['--no-ext-diff', '--no-textconv', ...(summary ? ['--stat=120'] : [])];
  if (view === 'status') return run(['status', '--short', '--branch', ...only]);
  if (view === 'log') {
    const format = ['--format=%h %ad %s', '--date=short', '--no-show-signature'];
    return run(['log', '-15', ...format, resolveCommit(run, commit), ...only]) || 'No commits.';
  }
  if (view === 'show') {
    const format = ['--format=%h %ad %s%n', '--date=short', '--no-show-signature'];
    return run(['show', ...format, ...diff, resolveCommit(run, commit), ...only]);
  }
  if (view === 'staged') return run(['diff', '--cached', ...diff, ...only]) || 'No changes.';
  const changed = run(['diff', ...diff, ...(commit ? [resolveCommit(run, commit)] : []), ...only]);
  // A diff leaves out new files, which looks as if they had not been created.
  const added = run(['ls-files', '--others', '--exclude-standard', '-z', ...only])
    .split('\0')
    .filter(Boolean);
  const list = added.slice(0, 50).join('\n') + (added.length > 50 ? '\n[' + (added.length - 50) + ' more]' : '');
  return [added.length && 'New files, not in Git yet:\n' + list, changed].filter(Boolean).join('\n\n') || 'No changes.';
}

/** Finds what git_restore would change. The approval prompt shows the same list. */
export function planRestore(project, { paths, commit }) {
  const run = gitAt(project);
  const id = resolveCommit(run, commit);
  const wanted = paths.map(input => {
    const name = input
      .split(/[\\/]/)
      .filter(part => part && part !== '.')
      .join('/');
    if (!name) throw Error('Name the files or folders to restore, not the whole project.');
    project.resolveProjectPath(name, true);
    return name;
  });
  const compare = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '-z'];
  const lines = new Map();
  for (const row of run([...compare, '--numstat', id, '--', ...wanted]).split('\0')) {
    const [, added, removed, name] = /^(\S+)\t(\S+)\t([^]+)$/.exec(row) ?? [];
    // Restoring reverses the difference.
    if (name) lines.set(name, { added: Number(removed) || 0, removed: Number(added) || 0 });
  }
  const restore = [];
  const kept = [];
  const raw = run([...compare, '--raw', '--abbrev=40', id, '--', ...wanted]).split('\0');
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [mode, , , , status] = raw[i].slice(1).split(' ');
    const name = raw[i + 1];
    if (status === 'A') kept.push(name);
    else if (!mode.startsWith('100')) throw Error(name + ' is a link or submodule. Restore it with run_terminal.');
    else restore.push({ path: name, ...lines.get(name) });
  }
  if (restore.length > fileLimit)
    throw Error(restore.length + ' files would change. Restore at most ' + fileLimit + ' at a time.');
  const same = [];
  for (const name of wanted) {
    if ([...restore.map(file => file.path), ...kept].some(file => file === name || file.startsWith(name + '/')))
      continue;
    if (!run(['ls-tree', '--name-only', id, '--', name]))
      throw Error(name + ' is not in commit ' + id.slice(0, 8) + '. Paths are case-sensitive.');
    same.push(name);
  }
  return { run, id, restore, kept, same };
}

function restoreFromCommit(project, args) {
  const { run, id, restore, kept, same } = planRestore(project, args);
  // A filter such as Git LFS runs a program that the repository chooses.
  for (const { path: file } of restore) {
    const filter = run(['check-attr', '-z', 'filter', '--', file]).split('\0')[2];
    if (!['unspecified', 'unset'].includes(filter))
      throw Error(file + ' uses the Git filter ' + filter + '. Restore it with run_terminal and git restore.');
  }
  // Read everything first, so that a problem leaves all files untouched. --filters applies line endings.
  const contents = restore.map(file => run(['cat-file', '--filters', id + ':' + file.path], { encoding: 'buffer' }));
  const changes = [];
  let problem;
  for (const [i, { path: file, added = 0, removed = 0 }] of restore.entries()) {
    try {
      changes.push({ ...project.writeSavedFile(file, contents[i]), path: file, added, removed });
    } catch (error) {
      if (!changes.length) throw error;
      problem = 'Stopped at ' + file + ': ' + (error.code ?? error.message);
      break;
    }
  }
  const text = [
    changes.length && 'Restored from commit ' + id.slice(0, 8) + ':',
    ...changes.map(change => change.path + '. Recovery ID ' + change.recovery_id),
    same.length && 'Already the same as in the commit: ' + same.join(', '),
    kept.length && 'Not in that commit, left as is: ' + kept.join(', '),
    problem,
  ];
  return { text: text.filter(Boolean).join('\n'), ...(changes.length && { changes }) };
}

export const runGitTool = (project, name, args) =>
  name === 'git_restore' ? restoreFromCommit(project, args) : inspectChanges(project, args);
