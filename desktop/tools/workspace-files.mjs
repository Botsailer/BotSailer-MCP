import { applyWorkspaceEdits, editSchema, readTextRange, readRange } from './text-edits.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const limit = 1024 * 1024;
const relative = z.string().min(1).max(512).describe('Path relative to the selected project folder.');
const directory = relative.optional().describe('Subfolder in the project. Defaults to ".".');
const text = z.string().max(32000);

export const files = {
  list_files: ['List up to 300 entries in a project folder.', { path: directory }],
  read_file: [
    'Read UTF-8 text, optionally by 1-based inclusive line range with numbered lines, or by character offset.',
    {
      path: relative,
      ...readRange,
      offset: z.number().int().min(0).optional(),
    },
  ],
  create_file: ['Create a new UTF-8 file in an existing folder. Never overwrites.', { path: relative, content: text }],
  edit_file: [
    'Replace a string, replace all, edit/delete lines, insert, or apply multiple file edits in order. Supports preview.',
    editSchema,
  ],
  create_directory: ['Create a folder including missing parents.', { path: relative }],
  restore_file: [
    'Restore a file from an edit/delete recovery ID. A replaced version is backed up.',
    { recovery_id: z.string().uuid() },
  ],
  move_file: [
    'Move or rename one file into an existing project folder. Never overwrites.',
    {
      path: relative,
      destination: relative,
    },
  ],
  delete_file: ['Remove one project file after saving a local recovery copy. No directories.', { path: relative }],
};

function inspectRegularFile(target) {
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Choose a regular file without links.');
  return stat;
}

function readUtf8File(target) {
  if (inspectRegularFile(target).size > limit) throw Error('Text files must be at most 1 MiB.');
  const bytes = fs.readFileSync(target);
  if (bytes.includes(0)) throw Error('Binary files are unsupported.');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

export class ProjectWorkspace {
  constructor(folder, recovery) {
    this.root = fs.realpathSync.native(path.resolve(folder));
    if (!fs.statSync(this.root).isDirectory() || this.root === path.parse(this.root).root)
      throw Error('Choose a project folder, not a drive root.');
    this.recovery = recovery;
  }

  // Only the final component may be missing. Reject junctions, alternate streams,
  // device names and Win32 path aliases before touching the target.
  resolveProjectPath(input = '.', create = false) {
    if (fs.realpathSync.native(this.root) !== this.root) throw Error('Project location changed. Restart the helper.');
    if (input === '.' && !create) return this.root;
    if (path.isAbsolute(input) || /[:<>"|?*\x00-\x1f]/.test(input)) throw Error('Use a relative project path.');
    const parts = input.split(/[\\/]/).filter(p => p && p !== '.');
    if (!parts.length) throw Error('A file or directory name is required.');
    let current = this.root;
    for (const [i, part] of parts.entries()) {
      if (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part))
        throw Error('Unsafe or reserved path component.');
      current = path.join(current, part);
      if (create && i === parts.length - 1) break; // created exclusively, never follow an existing link
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink() || (i < parts.length - 1 && !info.isDirectory()))
        throw Error('Links and junctions are unsupported.');
      const actual = fs.realpathSync.native(current);
      const rel = path.relative(this.root, actual);
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
        throw Error('Path outside the project.');
    }
    return current;
  }

  saveRecoveryCopy(target) {
    const id = randomUUID();
    const folder = path.join(this.recovery, id);
    fs.mkdirSync(folder, { recursive: true });
    const copy = path.join(folder, 'original');
    fs.writeFileSync(
      path.join(folder, 'restore.json'),
      JSON.stringify({ root: this.root, path: path.relative(this.root, target) }),
      { flag: 'wx' },
    );
    fs.copyFileSync(target, copy, fs.constants.COPYFILE_EXCL);
    console.log('Recovery copy saved in', copy);
    return id;
  }

  readTextFile(target) {
    return readUtf8File(target);
  }
  replaceTextFile(target, content) {
    if (Buffer.byteLength(content) > limit) throw Error('Result exceeds 1 MiB.');
    inspectRegularFile(target);
    const id = this.saveRecoveryCopy(target);
    const temp = path.join(path.dirname(target), '.botsailer-' + randomUUID() + '.tmp');
    fs.writeFileSync(temp, content, { flag: 'wx', mode: fs.statSync(target).mode });
    try {
      fs.renameSync(temp, target);
    } catch (error) {
      fs.unlinkSync(temp);
      throw error;
    }
    return id;
  }
  runFileTool(name, args) {
    if (name === 'edit_file') return applyWorkspaceEdits(this, args);
    if (name === 'restore_file') {
      const dir = path.join(this.recovery, args.recovery_id);
      const meta = JSON.parse(readUtf8File(path.join(dir, 'restore.json')));
      if (meta.root !== this.root) throw Error('That recovery ID belongs to a different project.');
      const dest = this.resolveProjectPath(meta.path, true),
        src = path.join(dir, 'original');
      inspectRegularFile(src);
      if (fs.existsSync(dest)) {
        this.resolveProjectPath(meta.path);
        const id = this.replaceTextFile(dest, readUtf8File(src));
        return 'Restored ' + meta.path + '. Recovery ID ' + id;
      }
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
      return 'Restored ' + meta.path;
    }
    if (name === 'create_directory') {
      if (path.isAbsolute(args.path) || args.path.split(/[\\/]/).includes('..'))
        throw Error('Use a relative project path.');
      let rel = '';
      for (const segment of args.path.split(/[\\/]/).filter(v => v && v !== '.')) {
        rel = path.join(rel, segment);
        const dir = this.resolveProjectPath(rel, true);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        if (!fs.statSync(this.resolveProjectPath(rel)).isDirectory()) throw Error('A file already exists here.');
      }
      return 'Directory ready: ' + args.path;
    }
    const target = this.resolveProjectPath(args.path, name === 'create_file');
    switch (name) {
      case 'list_files': {
        const names = fs.readdirSync(target, { withFileTypes: true });
        return (
          names
            .slice(0, 300)
            .map(e => e.name + (e.isDirectory() ? '/' : ''))
            .join('\n') + (names.length > 300 ? '\n[Listing truncated]' : '') || '(empty directory)'
        );
      }
      case 'read_file':
        return readTextRange(readUtf8File(target), args);
      case 'create_file':
        fs.writeFileSync(target, args.content, { flag: 'wx' });
        return 'Created ' + args.path;
      case 'move_file': {
        inspectRegularFile(target);
        const dest = this.resolveProjectPath(args.destination, true);
        fs.copyFileSync(target, dest, fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(target);
        return 'Moved ' + args.path + ' to ' + args.destination;
      }
      case 'delete_file': {
        inspectRegularFile(target);
        const id = this.saveRecoveryCopy(target);
        fs.unlinkSync(target);
        return 'Removed ' + args.path + '. Recovery ID ' + id;
      }
      default:
        throw Error('Unknown operation.');
    }
  }
}

export const commandSchema = {
  command: z.enum([
    'npm install',
    'npm run build',
    'npm test',
    'npm run lint',
    'npm run typecheck',
    'npm run type-check',
    'bun test',
    'bun install',
    'bun run build',
    'bun run lint',
    'bun run typecheck',
  ]),
  path: directory,
};
