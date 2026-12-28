import { z } from 'zod';
import { countChanges, diffLines, splitLines } from './line-diff.mjs';

const number = z.number().int().positive();
const text = z.string().max(200000);
const change = {
  path: z.string().min(1).max(512),
  old_text: text
    .min(1)
    .optional()
    .describe('Existing text to replace, copied from the file with enough lines to be unique.'),
  new_text: text.describe('Replacement or inserted text. Empty deletes the selection.'),
  replace_all: z.boolean().optional().describe('Replace every match of old_text.'),
  start_line: number
    .optional()
    .describe('Without old_text: 1-based line to replace, or insert before. With old_text: search from this line.'),
  end_line: number.optional().describe('Last line, inclusive. Without old_text it defaults to start_line.'),
  insert_before: z.boolean().optional().describe('Insert before start_line. Use line count + 1 to append.'),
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
    .describe(
      'Several changes, instead of the fields above. Applied in order: line numbers refer to the result so far.',
    ),
  preview: z.boolean().optional().describe('Return the proposed changes without writing.'),
};
export const readRange = {
  start_line: number.optional(),
  end_line: number.optional(),
  numbered: z.boolean().optional().describe('Prefix each line with its number. Leave the prefixes out of edits.'),
};

const maxOutput = 24000;

export function readTextRange(content, args) {
  if (args.offset !== undefined && (args.start_line || args.end_line || args.numbered))
    throw Error('Choose offset or line numbers.');
  if (!args.start_line && !args.end_line && !args.numbered) {
    const start = args.offset ?? 0;
    let end = start + maxOutput;
    if (/[\uD800-\uDBFF]/.test(content.charAt(end - 1))) end--;
    if (end >= content.length) return content.slice(start);
    const line = content.slice(0, end).split('\n').length;
    const total = splitLines(content).length;
    return (
      content.slice(start, end) + '\n[Continue at offset ' + end + ', in line ' + line + ' of ' + total + ' lines]'
    );
  }
  const lines = splitLines(content);
  const start = args.start_line ?? 1;
  const end = Math.min(args.end_line ?? lines.length, lines.length);
  if (start > Math.max(lines.length, 1)) throw Error('The file has only ' + lines.length + ' lines.');
  if (args.end_line && args.end_line < start) throw Error('end_line is before start_line.');
  const out = [];
  let size = 0;
  for (let n = start; n <= end; n++) {
    const line = (args.numbered ? n + ' | ' : '') + lines[n - 1];
    size += line.length + 1;
    if (size > maxOutput) {
      out.push(
        line.length >= maxOutput
          ? '[Line ' + n + ' is too long. Use offset instead.]'
          : '[Continue at line ' + n + ' of ' + lines.length + ']',
      );
      break;
    }
    out.push(line);
  }
  return out.join('\n');
}

const numbered = (lines, from, to) =>
  lines
    .slice(from, to)
    .map((line, i) => from + i + 1 + ' | ' + line.slice(0, 200))
    .join('\n');
const indentOf = line => /^[ \t]*/.exec(line)[0];
const isNumbered = lines => lines.length > 0 && lines.every(line => /^\s*\d+ \| ?/.test(line));

/** Line ranges where every line equals the wanted one after `normalize`. */
function findLines(lines, wanted, normalize, from, to) {
  const needle = wanted.map(normalize);
  const found = [];
  const last = to - needle.length;
  for (let i = from; i <= last; i++) {
    let j = 0;
    while (j < needle.length && normalize(lines[i + j]) === needle[j]) j++;
    if (j === needle.length) {
      found.push(i);
      i += needle.length - 1;
    }
  }
  return found;
}

/** New lines moved from the indentation the model used to the one in the file. Null if that is ambiguous. */
function reindent(wanted, actual, added) {
  const shifts = new Map();
  for (const [i, line] of wanted.entries()) if (line.trim()) shifts.set(indentOf(line), indentOf(actual[i]));
  const [from, to] = shifts.entries().next().value;
  const prefix = to.endsWith(from) ? to.slice(0, to.length - from.length) : null;
  const surplus = from.endsWith(to) ? from.slice(0, from.length - to.length) : null;
  const result = [];
  for (const line of added) {
    const indent = indentOf(line);
    if (!line.trim()) result.push('');
    else if (shifts.has(indent)) result.push(shifts.get(indent) + line.slice(indent.length));
    else if (prefix !== null) result.push(prefix + line);
    else if (surplus !== null && line.startsWith(surplus)) result.push(line.slice(surplus.length));
    else return null;
  }
  return result;
}

function pairs(value) {
  const set = new Set();
  for (let i = 0; i < value.length - 1; i++) set.add(value.slice(i, i + 2));
  return set;
}

/** Point the model at the text it probably meant, so it does not need to read the whole file again. */
function describeClosest(lines, wanted) {
  const target = wanted.map(line => line.trim());
  const exact = new Set(target.filter(Boolean));
  const first = pairs(target.find(Boolean) ?? '');
  let best = { score: 0.5, at: -1 };
  // Bounded work: one pass, comparing whole lines first and letter pairs for the opening line.
  for (let i = 0; i < Math.min(lines.length, 50000); i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let score = 0;
    if (exact.has(line)) {
      const offset = Math.max(target.indexOf(line), 0);
      const from = Math.max(i - offset, 0);
      score = 1 + target.filter((t, j) => t && lines[from + j]?.trim() === t).length;
      if (score > best.score) best = { score, at: from };
    } else if (first.size && line.length < 400) {
      const other = pairs(line);
      let shared = 0;
      for (const pair of other) if (first.has(pair)) shared++;
      score = (2 * shared) / (other.size + first.size);
      if (score > best.score) best = { score, at: i };
    }
  }
  if (best.at < 0) return ' Read the file again.';
  const to = Math.min(best.at + Math.min(wanted.length, 12), lines.length);
  return ' The closest text is:\n' + numbered(lines, best.at, to);
}

/** Works on text with \n line endings. Returns the new text and how the match was found. */
function applyTextChange(content, { path, old_text, new_text, start_line, end_line, insert_before, replace_all }) {
  const lines = content.split('\n');
  const trailing = content.endsWith('\n');
  if (trailing) lines.pop();
  let added = new_text.replace(/\r\n/g, '\n');
  const join = result => result.join('\n') + (trailing && result.length ? '\n' : '');
  const inFile = ' in ' + path + '. ';

  if (old_text === undefined) {
    if (!start_line || replace_all || (insert_before && end_line))
      throw Error('Give old_text, or start_line with an optional end_line or insert_before.');
    const last = end_line ?? start_line;
    if (last < start_line || last > lines.length + (insert_before ? 1 : 0))
      throw Error('Lines ' + start_line + ' to ' + last + ' do not fit. ' + path + ' has ' + lines.length + ' lines.');
    const block = added === '' ? [] : added.split('\n');
    if (added !== '\n' && block.at(-1) === '') block.pop();
    return {
      text: join([...lines.slice(0, start_line - 1), ...block, ...lines.slice(insert_before ? start_line - 1 : last)]),
    };
  }

  if (insert_before) throw Error('insert_before works with start_line, not old_text.');
  let wanted = old_text.replace(/\r\n/g, '\n');
  const from = (start_line ?? 1) - 1;
  const to = Math.min(end_line ?? lines.length, lines.length);
  // Offsets of the searched part. Without a range this is the whole text, including its last line break.
  const begin = start_line ? lines.slice(0, from).join('\n').length + (from ? 1 : 0) : 0;
  const finish = end_line ? lines.slice(0, to).join('\n').length : content.length;

  const locate = () => {
    const found = [];
    for (
      let i = content.indexOf(wanted, begin);
      i >= 0 && i + wanted.length <= finish;
      i = content.indexOf(wanted, i + wanted.length)
    )
      found.push(i);
    return found;
  };
  let matches = locate();
  let note;
  if (!matches.length && isNumbered(wanted.split('\n').filter(Boolean))) {
    // Copied from a numbered read.
    const strip = value => value.replace(/^\s*\d+ \| ?/gm, '');
    wanted = strip(wanted);
    if (isNumbered(added.split('\n').filter(Boolean))) added = strip(added);
    matches = locate();
    note = 'Ignored the line numbers in old_text.';
  }
  const lineOf = offset => content.slice(0, offset).split('\n').length;
  const ambiguous = at =>
    Error(
      'old_text matches ' +
        at.length +
        ' places' +
        inFile +
        'Lines ' +
        at.slice(0, 20).join(', ') +
        '. Add surrounding lines, set start_line, or use replace_all.',
    );
  if (matches.length) {
    if (matches.length > 1 && !replace_all) throw ambiguous(matches.map(lineOf));
    let text = content.slice(0, matches[0]);
    for (const [i, at] of matches.entries()) text += added + content.slice(at + wanted.length, matches[i + 1]);
    return { text, note };
  }

  // Whole lines that differ only in spacing. Never guess between similar words.
  const block = splitLines(wanted);
  if (block.some(line => line.trim())) {
    for (const normalize of [line => line.trimEnd(), line => line.trim()]) {
      const found = findLines(lines, block, normalize, from, to);
      if (found.length > 1) throw ambiguous(found.map(i => i + 1));
      if (!found.length) continue;
      const at = found[0];
      const actual = lines.slice(at, at + block.length);
      const moved = reindent(block, actual, added === '' ? [] : splitLines(added));
      if (!moved) break;
      return {
        text: join([...lines.slice(0, at), ...moved, ...lines.slice(at + block.length)]),
        note: 'Matched after ignoring differences in spacing, and kept the indentation of the file.',
      };
    }
  }
  const done = added.trim().length > 3 ? content.indexOf(added) : -1;
  if (done >= 0)
    throw Error(
      'old_text was not found' +
        inFile +
        'new_text is already there at line ' +
        lineOf(done) +
        ', so this change may be done.',
    );
  throw Error('old_text was not found' + inFile.trimEnd() + describeClosest(lines, block));
}

/** Put the file's own line endings back. Lines outside the change keep theirs, even in mixed files. */
function restoreLineEndings(original, updated) {
  if (!original.includes('\r\n')) return updated;
  if (!/(^|[^\r])\n/.test(original)) return updated.replace(/\n/g, '\r\n');
  const before = original.split(/(?<=\n)/);
  const after = updated.split(/(?<=\n)/);
  const plain = line => line.replace(/\r\n$/, '\n');
  let head = 0;
  while (head < before.length && head < after.length && plain(before[head]) === after[head]) head++;
  let tail = 0;
  while (
    tail < Math.min(before.length, after.length) - head &&
    plain(before[before.length - 1 - tail]) === after[after.length - 1 - tail]
  )
    tail++;
  const crlf = original.split('\r\n').length * 2 > original.split('\n').length;
  return [
    ...before.slice(0, head),
    ...after.slice(head, after.length - tail).map(line => (crlf ? line.replace(/\n$/, '\r\n') : line)),
    ...before.slice(before.length - tail),
  ].join('');
}

const contextLines = 2;
function formatHunks(hunks, before, after, withRemoved) {
  const out = [];
  for (const h of hunks) {
    const from = Math.max(h.bStart - contextLines, 0);
    const to = Math.min(h.bEnd + contextLines, after.length);
    if (withRemoved) {
      out.push('@@ line ' + (h.aStart + 1) + ' @@');
      out.push(...after.slice(from, h.bStart).map(line => '  ' + line));
      out.push(...before.slice(h.aStart, h.aEnd).map(line => '- ' + line));
      out.push(...after.slice(h.bStart, h.bEnd).map(line => '+ ' + line));
      out.push(...after.slice(h.bEnd, to).map(line => '  ' + line));
    } else if (h.bEnd - h.bStart > 12) {
      out.push(numbered(after, from, h.bStart + 4), '...', numbered(after, h.bEnd - 4, to));
    } else out.push(numbered(after, from, to));
    if (out.length > 400) break;
  }
  return out.join('\n');
}

export function applyWorkspaceEdits(project, { edits, preview: dryRun, ...one }) {
  if (edits && Object.keys(one).length) throw Error('Provide one change or an edits array.');
  if (!edits && (one.path === undefined || one.new_text === undefined))
    throw Error('Provide path and new_text, or edits.');
  const plan = new Map();
  for (const [i, item] of (edits ?? [one]).entries()) {
    const target = project.resolveProjectPath(item.path);
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    if (!plan.has(key)) {
      const original = project.readTextFile(target);
      plan.set(key, { target, original, updated: original.replace(/\r\n/g, '\n'), label: item.path, notes: new Set() });
    }
    const file = plan.get(key);
    try {
      const { text: updated, note } = applyTextChange(file.updated, item);
      file.updated = updated;
      if (note) file.notes.add(note);
    } catch (error) {
      if (edits?.length > 1)
        error.message = 'Edit ' + (i + 1) + ' of ' + edits.length + ' failed, so nothing was written. ' + error.message;
      throw error;
    }
  }
  const changed = [];
  for (const file of plan.values()) {
    file.updated = restoreLineEndings(file.original, file.updated);
    if (file.updated === file.original) continue;
    file.before = splitLines(file.original);
    file.after = splitLines(file.updated);
    file.hunks = diffLines(file.before, file.after);
    Object.assign(file, countChanges(file.hunks));
    changed.push(file);
  }
  if (!changed.length) return 'No changes.';
  const summary = f => f.label + ' +' + f.added + ' -' + f.removed;
  if (dryRun)
    return changed
      .map(f => [summary(f), ...f.notes, formatHunks(f.hunks, f.before, f.after, true).slice(0, 6000)].join('\n'))
      .join('\n')
      .slice(0, maxOutput);
  // Validate the entire plan before the first write. Keep separate recovery copies per file.
  const done = [];
  try {
    for (const f of changed) {
      if (project.readTextFile(f.target) !== f.original) throw Error(f.label + ' changed meanwhile. Read it again.');
      f.id = project.replaceTextFile(f.target, f.updated);
      done.push(f);
    }
  } catch (error) {
    for (const f of done.reverse()) {
      if (project.readTextFile(f.target) === f.updated) project.replaceTextFile(f.target, f.original);
    }
    throw error;
  }
  const details = done.map(f =>
    [f.label + ' now reads:', formatHunks(f.hunks, f.before, f.after, false), ...f.notes].join('\n'),
  );
  return {
    text: [...done.map(f => 'Edited ' + summary(f) + '. Recovery ID ' + f.id), details.join('\n').slice(0, 6000)].join(
      '\n',
    ),
    changes: done.map(f => ({
      action: 'edited',
      path: f.label,
      added: f.added,
      removed: f.removed,
      recovery_id: f.id,
    })),
  };
}
