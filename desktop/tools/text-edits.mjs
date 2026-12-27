import { z } from 'zod';

const number = z.number().int().positive();
const text = z.string().max(64000);
const change = {
  path: z.string().min(1).max(512),
  old_text: text.min(1).optional().describe('Exact match. Must be unique unless replace_all is true.'),
  replace_all: z.boolean().optional(),
  start_line: number.optional().describe('1-based line to replace, or insert before.'),
  end_line: number.optional().describe('Last line to replace, inclusive. Defaults to start_line.'),
  insert_before: z.boolean().optional().describe('Insert before start_line. Use line count + 1 to append.'),
  new_text: text.describe('Replacement or inserted text. Empty deletes the selection.'),
};
export const editSchema = {
  ...change,
  path: change.path.optional(),
  new_text: text.optional(),
  edits: z
    .array(z.strictObject(change))
    .min(1)
    .max(40)
    .optional()
    .describe('Batch alternative. Applied in order, with each line number referring to the result of preceding edits.'),
  preview: z.boolean().optional().describe('Return the proposed changes without writing.'),
};
export const readRange = {
  start_line: number.optional(),
  end_line: number.optional(),
  numbered: z.boolean().optional(),
};

export function readTextRange(content, args) {
  if (args.offset !== undefined && (args.start_line || args.end_line || args.numbered))
    throw Error('Choose offset or line numbers.');
  if (!args.start_line && !args.end_line && !args.numbered) {
    const start = args.offset ?? 0;
    let end = start + 24000;
    if (/[\uD800-\uDBFF]/.test(content.charAt(end - 1))) end--;
    return content.slice(start, end) + (end < content.length ? '\n[Continue at offset ' + end + ']' : '');
  }
  const lines = content.split(/\r?\n/);
  const start = args.start_line ?? 1;
  const end = Math.min(args.end_line ?? lines.length, lines.length);
  if (end < start) throw Error('Invalid line range.');
  const out = [];
  let size = 0;
  for (let n = start; n <= end; n++) {
    const line = (args.numbered ? n + ' | ' : '') + lines[n - 1];
    size += line.length + 1;
    if (size > 24000) {
      out.push(line.length >= 24000 ? '[Long line. Use offset instead.]' : '[Continue at line ' + n + ']');
      break;
    }
    out.push(line);
  }
  return out.join('\n');
}

function applyTextChange(content, change) {
  const { old_text, new_text, start_line, end_line, insert_before, replace_all } = change;
  const nl = content.includes('\r\n') ? '\r\n' : '\n';
  const replacement = new_text.replace(/\r?\n/g, nl);
  if (old_text !== undefined) {
    if (start_line || end_line || insert_before) throw Error('Choose exact text or a line range.');
    const match = old_text.replace(/\r?\n/g, nl);
    const index = content.indexOf(match);
    if (index < 0 || (!replace_all && index !== content.lastIndexOf(match)))
      throw Error('Expected a unique match. Read again or set replace_all for repeated text.');
    const parts = content.split(match);
    if (content.length + (parts.length - 1) * (replacement.length - match.length) > 1048576)
      throw Error('Result exceeds 1 MiB.');
    return parts.join(replacement);
  }
  if (!start_line || replace_all || (insert_before && end_line)) throw Error('Specify old_text or a valid start_line.');
  const lines = content.split(nl);
  const trailing = content.endsWith(nl);
  if (trailing) lines.pop();
  const last = end_line ?? start_line;
  if (last < start_line || last > lines.length + (insert_before ? 1 : 0)) throw Error('Invalid line range.');
  const added = replacement === '' ? [] : replacement.split(nl);
  if (added.at(-1) === '') added.pop();
  const result = [...lines.slice(0, start_line - 1), ...added, ...lines.slice(insert_before ? start_line - 1 : last)];
  return result.join(nl) + (trailing && result.length ? nl : '');
}

function formatEditPreview(file, before, after) {
  const a = before.split(/\r?\n/),
    b = after.split(/\r?\n/);
  let first = 0,
    tail = 0;
  while (first < a.length && a[first] === b[first]) first++;
  while (tail < Math.min(a.length, b.length) - first && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return [
    file + ' from line ' + (first + 1),
    ...a.slice(first, a.length - tail).map(v => '- ' + v),
    ...b.slice(first, b.length - tail).map(v => '+ ' + v),
  ]
    .join('\n')
    .slice(0, 6000);
}

export function applyWorkspaceEdits(project, { edits, preview: dryRun, ...one }) {
  if (edits && Object.keys(one).length) throw Error('Provide one change or an edits array.');
  const plan = new Map();
  for (const item of edits ?? [z.strictObject(change).parse(one)]) {
    const target = project.resolveProjectPath(item.path);
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    if (!plan.has(key)) {
      const original = project.readTextFile(target);
      plan.set(key, { target, original, updated: original, label: item.path });
    }
    const file = plan.get(key);
    const bom = file.updated.startsWith('\uFEFF') ? '\uFEFF' : '';
    file.updated = bom + applyTextChange(file.updated.slice(bom.length), item);
    if (Buffer.byteLength(file.updated) > 1048576) throw Error('Result exceeds 1 MiB.');
  }
  const changed = Array.from(plan.values()).filter(f => f.updated !== f.original);
  if (!changed.length) return 'No changes.';
  if (dryRun)
    return changed
      .map(f => formatEditPreview(f.label, f.original, f.updated))
      .join('\n')
      .slice(0, 24000);
  // Validate the entire plan before the first write. Keep separate recovery copies per file.
  const done = [];
  try {
    for (const f of changed) {
      if (project.readTextFile(f.target) !== f.original) throw Error('File changed. Read again.');
      f.id = project.replaceTextFile(f.target, f.updated);
      done.push(f);
    }
  } catch (error) {
    for (const f of done.reverse()) {
      if (project.readTextFile(f.target) === f.updated) project.replaceTextFile(f.target, f.original);
    }
    throw error;
  }
  return done.map(f => 'Edited ' + f.label + '. Recovery ID ' + f.id).join('\n');
}
