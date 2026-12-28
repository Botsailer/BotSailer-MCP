// Windows projects still hold UTF-16 and ANSI files. Read them as text and write them back unchanged in kind.
const ansi = new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i));
const ansiBytes = new Map(Array.from(ansi, (ch, i) => [ch, i]));

const marks = [
  { encoding: 'utf-8', bytes: [0xef, 0xbb, 0xbf] },
  { encoding: 'utf-16le', bytes: [0xff, 0xfe] },
  { encoding: 'utf-16be', bytes: [0xfe, 0xff] },
];

/** Text without its byte order mark, plus what is needed to write it back. Null for binary data. */
export function decodeText(bytes) {
  const mark = marks.find(m => m.bytes.every((byte, i) => bytes[i] === byte));
  try {
    if (mark) {
      const text = new TextDecoder(mark.encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
      return { text: text.slice(1), encoding: mark.encoding, bom: true };
    }
    if (bytes.includes(0)) return null;
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8', bom: false };
  } catch {
    if (mark) return null;
  }
  return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252', bom: false };
}

export function encodeText(text, { encoding, bom }) {
  if (encoding === 'windows-1252') {
    return Buffer.from(
      Array.from(text, ch => {
        const byte = ansiBytes.get(ch);
        if (byte === undefined)
          throw Error('This file uses windows-1252, which cannot store "' + ch + '". Use another character.');
        return byte;
      }),
    );
  }
  const bytes = Buffer.from((bom ? '\uFEFF' : '') + text, encoding === 'utf-8' ? 'utf8' : 'utf16le');
  return encoding === 'utf-16be' ? bytes.swap16() : bytes;
}

export function describeText(text) {
  const crlf = text.split('\r\n').length - 1;
  const lf = text.split('\n').length - 1 - crlf;
  const indents = { tabs: 0, spaces: 0 };
  let step = 0;
  for (const [indent] of text.slice(0, 200000).matchAll(/^(?:\t+|  +)(?=\S)/gm)) {
    if (indent[0] === '\t') indents.tabs++;
    else {
      indents.spaces++;
      if (!step || indent.length < step) step = indent.length;
    }
  }
  return {
    lines: countLines(text),
    line_endings: crlf && lf ? 'mixed' : crlf ? 'crlf' : lf ? 'lf' : 'none',
    ends_with_newline: text.endsWith('\n'),
    indent: indents.tabs > indents.spaces ? 'tabs' : indents.spaces ? step + ' spaces' : 'none',
  };
}

export const countLines = text => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);
