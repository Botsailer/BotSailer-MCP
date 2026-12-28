// Myers' O(ND) line diff. Very different files fall back to one replaced block instead of using much memory.
const maxEdits = 1500;

/** Changed regions as { aStart, aEnd, bStart, bEnd }, 0-based and end-exclusive, in order. */
export function diffLines(a, b) {
  let start = 0;
  let aEnd = a.length;
  let bEnd = b.length;
  while (start < aEnd && start < bEnd && a[start] === b[start]) start++;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }
  if (start === aEnd && start === bEnd) return [];
  const whole = [{ aStart: start, aEnd, bStart: start, bEnd }];
  if (start === aEnd || start === bEnd) return whole;

  const n = aEnd - start;
  const m = bEnd - start;
  const limit = Math.min(n + m, maxEdits);
  const furthest = new Int32Array(2 * limit + 3);
  const mid = limit + 1;
  const trace = [];
  let found = -1;
  for (let d = 0; d <= limit && found < 0; d++) {
    trace.push(furthest.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && furthest[mid + k - 1] < furthest[mid + k + 1]);
      let x = down ? furthest[mid + k + 1] : furthest[mid + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      furthest[mid + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return whole;

  const hunks = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const row = trace[d]; // the state before round d, centred on index d + 1
    const at = k => row[k + d + 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const px = down ? at(k + 1) : at(k - 1);
    const py = px - (down ? k + 1 : k - 1);
    const edit = {
      aStart: start + px,
      aEnd: start + px + (down ? 0 : 1),
      bStart: start + py,
      bEnd: start + py + (down ? 1 : 0),
    };
    const next = hunks[0];
    if (next && next.aStart === edit.aEnd && next.bStart === edit.bEnd) {
      next.aStart = edit.aStart;
      next.bStart = edit.bStart;
    } else hunks.unshift(edit);
    x = px;
    y = py;
  }
  return hunks;
}

export const splitLines = text => {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

export function countChanges(hunks) {
  let added = 0;
  let removed = 0;
  for (const h of hunks) {
    added += h.bEnd - h.bStart;
    removed += h.aEnd - h.aStart;
  }
  return { added, removed };
}
