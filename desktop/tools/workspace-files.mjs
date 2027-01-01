import { applyWorkspaceEdits, editSchema, readTextRange, readRange } from './text-edits.mjs';
import { decodeText, describeText, encodeText } from './text-encoding.mjs';
import { listProjectFiles, skip } from './file-search.mjs';
import { splitLines } from './line-diff.mjs';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const limit = 10 * 1024 * 1024;
const relative = z
  .string()
  .min(1)
  .max(512)
  .describe('Project-relative path, or an absolute drive path when Autonomous access to all drives is enabled.');
const directory = relative.optional().describe('Subfolder in the project. Defaults to ".".');
const text = z.string().max(200000);
const recoveryId = z.string().uuid();

export const files = {
  list_files: [
    'List up to 300 entries in a project folder, or a tree with depth.',
    { path: directory, depth: z.number().int().min(1).max(6).optional().describe('Folder levels. Default 1.') },
  ],
  file_info: [
    'Get size, encoding, line count, line endings, indentation and dates of files without reading them into the chat.',
    { paths: z.array(relative).min(1).max(30) },
  ],
  read_file: [
    'Read a text file, or a 1-based inclusive line range of it. Any common encoding, up to 10 MB.',
    {
      path: relative,
      ...readRange,
      offset: z.number().int().min(0).optional(),
    },
  ],
  create_file: [
    'Create a UTF-8 file and any missing folders. Refuses to replace a file unless overwrite is true.',
    { path: relative, content: text, overwrite: z.boolean().optional() },
  ],
  edit_file: [
    'Replace text in a file by old_text and new_text, or edit lines by number. Returns the changed lines with numbers. Send small edits instead of whole files. Several edits can go in one call.',
    editSchema,
  ],
  create_directory: ['Create a folder including missing parents.', { path: relative }],
  restore_file: [
    'Restore the saved copy of a file by recovery ID, even if it changed since. The current version is backed up.',
    { recovery_id: recoveryId },
  ],
  undo_changes: [
    'Undo file changes by recovery ID, newest first. Stops if a file has changed since.',
    { recovery_ids: z.array(recoveryId).min(1).max(100) },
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

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function readBytes(target) {
  if (inspectRegularFile(target).size > limit) throw Error('Text files must be at most 10 MB.');
  return fs.readFileSync(target);
}

function readDocument(target) {
  const document = decodeText(readBytes(target));
  if (!document) throw Error('Binary files are unsupported.');
  return document;
}

// Editors, indexers and virus scanners briefly lock files on Windows.
function retryLocked(action) {
  for (const wait of [20, 60, 150, 400, 0]) {
    try {
      return action();
    } catch (error) {
      if (!wait || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
  return undefined;
}

export class ProjectWorkspace {
  constructor(folder, recovery) {
    this.root = fs.realpathSync.native(path.resolve(folder));
    if (!fs.statSync(this.root).isDirectory() || this.root === path.parse(this.root).root)
      throw Error('Choose a project folder, not a drive root.');
    this.recovery = recovery;
  }

  // Scope belongs to one approved call. Never change the workspace shared by sessions.
  withDriveAccess() {
    return Object.assign(Object.create(this), { driveAccess: true });
  }

  pathBase(input) {
    if (!path.isAbsolute(input)) return { base: this.root, rest: input };
    if (!this.driveAccess || !/^[a-z]:[\\/]/i.test(input))
      throw Error('Use a project-relative path. Absolute drive paths require Autonomous file access to all drives.');
    return { base: path.parse(input).root, rest: input.slice(3) };
  }

  // Only the final component may be missing. Reject junctions, alternate streams,
  // device names and Win32 path aliases before touching the target.
  resolveProjectPath(input = '.', create = false) {
    if (fs.realpathSync.native(this.root) !== this.root) throw Error('Project location changed. Restart the helper.');
    if (input === '.' && !create) return this.root;
    const { base, rest } = this.pathBase(input);
    if (!rest && !create) return fs.realpathSync.native(base);
    if (/[:<>"|?*\x00-\x1f]/.test(rest)) throw Error('Invalid path.');
    const parts = rest.split(/[\\/]/).filter(p => p && p !== '.');
    if (!parts.length) throw Error('A file or directory name is required.');
    let current = base;
    for (const [i, part] of parts.entries()) {
      if (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part))
        throw Error('Unsafe or reserved path component.');
      current = path.join(current, part);
      if (create && i === parts.length - 1) break; // created exclusively, never follow an existing link
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink() || (i < parts.length - 1 && !info.isDirectory()))
        throw Error('Links and junctions are unsupported.');
      const actual = fs.realpathSync.native(current);
      const rel = path.relative(base, actual);
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
        throw Error('Path outside the project.');
    }
    return current;
  }

  /** Record how to undo a change. `after` identifies the content it left behind. */
  saveRecovery(target, { action, after, to, bytes }) {
    const id = randomUUID();
    const folder = path.join(this.recovery, id);
    fs.mkdirSync(folder, { recursive: true });
    const relativePath = file => {
      if (!file) return undefined;
      const rel = path.relative(this.root, file);
      return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? file : rel;
    };
    const record = { root: this.root, path: relativePath(target), action, after, to: relativePath(to) };
    fs.writeFileSync(path.join(folder, 'restore.json'), JSON.stringify(record), { flag: 'wx' });
    if (bytes) {
      fs.writeFileSync(path.join(folder, 'original'), bytes, { flag: 'wx' });
      console.log('Recovery copy saved in', path.join(folder, 'original'));
    }
    return id;
  }

  /** Text without a byte order mark. */
  readTextFile(target) {
    return readDocument(target).text;
  }

  /** Keeps the encoding and byte order mark of the file. */
  replaceTextFile(target, content) {
    return this.replaceFile(target, encodeText(content, readDocument(target)));
  }

  replaceFile(target, bytes) {
    if (bytes.length > limit) throw Error('Result exceeds 10 MB.');
    const previous = readBytes(target);
    const id = this.saveRecovery(target, { action: 'edited', after: hash(bytes), bytes: previous });
    const temp = path.join(path.dirname(target), '.botsailer-' + randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, bytes, { flag: 'wx', mode: fs.statSync(target).mode });
      retryLocked(() => fs.renameSync(temp, target));
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
    return id;
  }

  exists(file) {
    try {
      return fs.existsSync(this.resolveProjectPath(file));
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  /** Writes a file that may be missing, with its folders. Returns the change for the result. */
  writeSavedFile(file, bytes) {
    this.createDirectory(path.dirname(file));
    const target = this.resolveProjectPath(file, true);
    if (fs.existsSync(target)) {
      this.resolveProjectPath(file);
      return { action: 'edited', recovery_id: this.replaceFile(target, bytes) };
    }
    fs.writeFileSync(target, bytes, { flag: 'wx' });
    return { action: 'created', recovery_id: this.saveRecovery(target, { action: 'created', after: hash(bytes) }) };
  }

  createDirectory(input) {
    const { base, rest } = this.pathBase(input);
    if (rest.split(/[\\/]/).includes('..')) throw Error('Use a relative project path.');
    let rel = path.isAbsolute(input) ? base : '';
    for (const segment of rest.split(/[\\/]/).filter(v => v && v !== '.')) {
      rel = path.join(rel, segment);
      const dir = this.resolveProjectPath(rel, true);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir);
      if (!fs.statSync(this.resolveProjectPath(rel)).isDirectory()) throw Error('A file already exists here.');
    }
  }

  readRecovery(id) {
    const folder = path.join(this.recovery, id);
    if (!fs.existsSync(path.join(folder, 'restore.json'))) throw Error('No such recovery ID.');
    const record = JSON.parse(fs.readFileSync(path.join(folder, 'restore.json'), 'utf8'));
    if (record.root !== this.root) throw Error('That recovery ID belongs to a different project.');
    const copy = path.join(folder, 'original');
    return { ...record, bytes: fs.existsSync(copy) ? readBytes(copy) : undefined };
  }

  /** The files that undoing these changes would touch, for the approval prompt. */
  recoveryPaths(ids) {
    return [...new Set(ids.map(id => this.readRecovery(id).path))];
  }

  /** Put one file back. Refuses when the file no longer holds what the change wrote. */
  undoChange(id) {
    const { path: file, action, after, to, bytes } = this.readRecovery(id);
    const label = file.split(path.sep).join('/');
    const current = this.resolveProjectPath(to ?? file, true);
    const exists = fs.existsSync(current);
    if (action !== 'deleted') {
      if (!exists) throw Error(label + ' no longer exists.');
      this.resolveProjectPath(to ?? file);
      if (after && hash(readBytes(current)) !== after)
        throw Error(label + ' has changed since. Undo the newer changes first, or use restore_file.');
    } else if (exists) throw Error(label + ' exists again.');
    if (action === 'created') {
      this.saveRecovery(current, { action: 'deleted', bytes: readBytes(current) });
      retryLocked(() => fs.unlinkSync(current));
    } else if (action === 'moved') {
      const back = this.resolveProjectPath(file, true);
      fs.copyFileSync(current, back, fs.constants.COPYFILE_EXCL);
      retryLocked(() => fs.unlinkSync(current));
    } else if (action === 'deleted') {
      this.createDirectory(path.dirname(file));
      fs.writeFileSync(this.resolveProjectPath(file, true), bytes, { flag: 'wx' });
    } else this.replaceFile(current, bytes);
    return label;
  }

  describeFile(input) {
    const target = this.resolveProjectPath(input);
    const stat = fs.lstatSync(target);
    const dates = { modified: stat.mtime.toISOString(), created: stat.birthtime.toISOString() };
    if (stat.isDirectory()) return { path: input, type: 'folder', entries: fs.readdirSync(target).length, ...dates };
    const info = { path: input, type: 'file', size_bytes: stat.size, ...dates, read_only: !(stat.mode & 0o200) };
    if (stat.size > limit) return { ...info, note: 'Too large to read or edit here. The limit is 10 MB.' };
    const bytes = readBytes(target);
    const document = decodeText(bytes);
    const sha256 = hash(bytes);
    if (!document) return { ...info, type: 'binary file', sha256 };
    return { ...info, encoding: document.encoding, bom: document.bom, ...describeText(document.text), sha256 };
  }

  listFolder(target, depth = 1) {
    const out = [];
    const visit = (folder, indent, left) => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        if (out.length === 300) return void out.push('[Listing truncated]');
        if (out.length > 300) return;
        const isFolder = entry.isDirectory();
        out.push(indent + entry.name + (isFolder ? '/' : ''));
        if (isFolder && left > 1 && !skip.has(entry.name))
          visit(path.join(folder, entry.name), indent + '  ', left - 1);
      }
    };
    visit(target, '', depth);
    return out.join('\n') || '(empty directory)';
  }

  /** Files with the same name elsewhere, for a path that does not exist. */
  suggestPaths(input) {
    const name = path.basename(input).toLowerCase();
    const found = [];
    for (const file of listProjectFiles(this)) {
      if (path.posix.basename(file).toLowerCase() === name && found.push(file) === 5) break;
    }
    return found;
  }

  /** Returns text, or { text, changes } when files were changed. */
  runFileTool(name, args) {
    const change = (action, file, id, { added = 0, removed = 0 } = {}, text = '') => ({
      text: text + '. Recovery ID ' + id,
      changes: [{ action, path: file, added, removed, recovery_id: id }],
    });
    const lineCount = bytes => splitLines(decodeText(bytes)?.text ?? '').length;
    if (name === 'edit_file') return applyWorkspaceEdits(this, args);
    if (name === 'file_info') {
      const rows = args.paths.map(input => {
        try {
          return this.describeFile(input);
        } catch (error) {
          return { path: input, error: error.code === 'ENOENT' ? 'Not found' : error.message };
        }
      });
      return rows.map(row => JSON.stringify(row)).join('\n');
    }
    if (name === 'undo_changes') {
      const undone = [];
      let problem;
      for (const id of args.recovery_ids) {
        try {
          undone.push({ id, label: this.undoChange(id) });
        } catch (error) {
          if (!undone.length) throw error;
          problem = 'Stopped: ' + error.message;
          break;
        }
      }
      return {
        text: [...undone.map(u => 'Undid the change to ' + u.label), problem].filter(Boolean).join('\n'),
        undone: undone.map(u => u.id),
      };
    }
    if (name === 'restore_file') {
      const { path: file, bytes } = this.readRecovery(args.recovery_id);
      if (!bytes) throw Error('This ID has no saved copy. Use undo_changes.');
      const dest = this.resolveProjectPath(file, true);
      if (fs.existsSync(dest)) {
        this.resolveProjectPath(file);
        return 'Restored ' + file + '. Recovery ID ' + this.replaceFile(dest, bytes);
      }
      this.createDirectory(path.dirname(file));
      fs.writeFileSync(dest, bytes, { flag: 'wx' });
      return 'Restored ' + file;
    }
    if (name === 'create_directory') {
      this.createDirectory(args.path);
      return 'Directory ready: ' + args.path;
    }
    if (name === 'create_file') {
      this.createDirectory(path.dirname(args.path));
      const target = this.resolveProjectPath(args.path, true);
      const bytes = Buffer.from(args.content);
      const added = splitLines(args.content).length;
      if (args.overwrite && fs.existsSync(target)) {
        this.resolveProjectPath(args.path);
        const removed = lineCount(readBytes(target));
        return change(
          'edited',
          args.path,
          this.replaceFile(target, bytes),
          { added, removed },
          'Replaced ' + args.path,
        );
      }
      fs.writeFileSync(target, bytes, { flag: 'wx' });
      const id = this.saveRecovery(target, { action: 'created', after: hash(bytes) });
      return change('created', args.path, id, { added }, 'Created ' + args.path);
    }
    const target = this.resolveProjectPath(args.path);
    switch (name) {
      case 'list_files':
        return this.listFolder(target, args.depth);
      case 'read_file':
        return readTextRange(this.readTextFile(target), args);
      case 'move_file': {
        inspectRegularFile(target);
        this.createDirectory(path.dirname(args.destination));
        const dest = this.resolveProjectPath(args.destination, true);
        fs.copyFileSync(target, dest, fs.constants.COPYFILE_EXCL);
        retryLocked(() => fs.unlinkSync(target));
        const id = this.saveRecovery(target, { action: 'moved', to: dest });
        return change('moved', args.destination, id, {}, 'Moved ' + args.path + ' to ' + args.destination);
      }
      case 'delete_file': {
        const bytes = inspectRegularFile(target).size > limit ? fs.readFileSync(target) : readBytes(target);
        const id = this.saveRecovery(target, { action: 'deleted', bytes });
        retryLocked(() => fs.unlinkSync(target));
        return change('deleted', args.path, id, { removed: lineCount(bytes) }, 'Removed ' + args.path);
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
