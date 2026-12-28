/**
 * Reads the JSON objects of a tool call. Models do not always keep to one tidy object per line, so
 * this follows JSON strings instead of lines or braces, and repairs mistakes that have one meaning.
 */
export interface CallRecord {
  /** The text as written. */
  text: string;
  /** Undefined when the text is not readable JSON, or has not finished arriving. */
  value?: Record<string, any>;
  error?: string;
}

const HEADER = /\{\s*"type"\s*:\s*"(?:function_call_start|function_call_end|description|parameter)"/g;

/** Index just after the object that opens at `start`, or -1 if it does not close. */
function endOfObject(content: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < content.length; i++) {
    const ch = content[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if ((ch === '}' || ch === ']') && --depth === 0) return i + 1;
  }
  return -1;
}

/** Escape raw control characters and unknown escapes in strings, and drop trailing commas. */
function repair(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inString) {
      if (ch === '"') inString = true;
      if (ch === ',' && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) continue;
      out += ch === '\u00a0' ? ' ' : ch;
    } else if (ch === '\\') {
      const next = text[i + 1] ?? '';
      const known =
        next === 'u' ? /^[\da-f]{4}/i.test(text.slice(i + 2, i + 6)) : next !== '' && '"\\/bfnrt'.includes(next);
      if (known) {
        out += ch + next;
        i++;
      } else out += '\\\\';
    } else {
      if (ch === '"') inString = false;
      out += ch < ' ' ? JSON.stringify(ch).slice(1, -1) : ch;
    }
  }
  return out;
}

function parse(text: string): Pick<CallRecord, 'value' | 'error'> {
  let error = '';
  for (const candidate of [text, repair(text)]) {
    try {
      return { value: JSON.parse(candidate) };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return { error };
}

export function readRecords(content: string): CallRecord[] {
  const records: CallRecord[] = [];
  for (let at = content.indexOf('{'); at >= 0; at = content.indexOf('{', at)) {
    const end = endOfObject(content, at);
    if (end > 0) {
      const text = content.slice(at, end);
      const { value } = parse(text);
      if (value) {
        if (typeof value.type === 'string') records.push({ text, value });
        at = end;
        continue;
      }
    }
    // A stray quote hides where this object ends. Continue at the next one that starts like a call line.
    HEADER.lastIndex = at + 1;
    const next = HEADER.exec(content)?.index ?? content.length;
    const text = content.slice(at, next).trim();
    records.push({ text, ...parse(text) });
    at = next;
  }
  return records;
}

/** Why a call must not run, worded for the model that wrote it. Null if every part is readable. */
export function describeCallProblem(content: string): string | null {
  const records = readRecords(content);
  const broken = records.find(r => !r.value);
  if (broken) {
    const key = /"key"\s*:\s*"([^"]+)"/.exec(broken.text)?.[1];
    return (
      `Nothing was run. ${key ? `The "${key}" parameter` : 'Part of the call'} is not valid JSON (${broken.error}). ` +
      'Inside a JSON string write " as \\", \\ as \\\\ and a line break as \\n. Then send the whole call again.'
    );
  }
  return records.some(r => r.value?.type === 'function_call_end') ? null : UNFINISHED_CALL;
}

export const UNFINISHED_CALL =
  'Nothing was run. The call stopped before its function_call_end line. Send it again. If it is long, split it into smaller calls.';
