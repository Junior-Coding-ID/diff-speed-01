// diff-speed-01 — FINAL LOCK v3: Exact Forward Myers + Int32 Line-ID
// Canonicalization + Slab-Backed Packed Triangular Trace.
//
// A faster drop-in for makefun-diff 1.0.0. Every answer is byte-identical
// to makefun-diff's for the same input: same line splitting, same common
// prefix/suffix trim, same greedy Myers search with the deletion-first
// tie-break, same patch layout (context 3, merge gap 6, '%' for bare lines).
//
// Speed comes from three changes versus the reference program:
//  1. Lines are canonicalized once to Int32 ids through a Map, so the
//     search and the snakes compare small integers instead of strings.
//  2. The Myers trace is stored as packed Int32 rows in fixed 16 MiB
//     slabs (one whole row per slab slot, never split, never copied), so
//     the search allocates no objects while it runs.
//  3. The patch is assembled from one fragment array with a single join.
//
// Written fresh for this entry. No code is copied from the reference
// program, jsdiff, or any public diff library.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const MERGE_GAP = 2 * CONTEXT;

// One trace slab: 4,194,304 Int32 = 16 MiB.
const SLAB_LEN = 4194304;

// Operation kinds inside the middle edit script.
const KEEP = 0;
const DEL = 1;
const INS = 2;

/** Split a text into lines the way makefun-diff does: cut after every '\n' (a '\r' stays part of its line); a last line without '\n' is a line too; the empty text has no lines. */
function splitLines(text) {
  const lines = [];
  let pos = 0;
  const len = text.length;
  for (;;) {
    const idx = text.indexOf('\n', pos);
    if (idx === -1) break;
    lines.push(text.slice(pos, idx + 1));
    pos = idx + 1;
  }
  if (pos < len) lines.push(text.slice(pos));
  return lines;
}

/** Count the lines of a text without building the array (fast path for identical texts). */
function countLines(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  if (text.length > 0 && text.charCodeAt(text.length - 1) !== 10) n++;
  return n;
}

/**
 * The middle edit script of the trimmed texts, as merged runs
 * [{ kind, count }] with kind KEEP / DEL / INS, in order.
 * oldIds / newIds are the canonical Int32 ids of the trimmed lines.
 */
function myersRuns(oldIds, newIds, n, m) {
  // ---- forward search: trace rows packed into slabs ----
  const slabs = [];
  let slab = new Int32Array(SLAB_LEN);
  slabs.push(slab);
  let slabOff = 0;
  const rowSlab = [];
  const rowOff = [];
  const allocRow = (len) => {
    if (slabOff + len > SLAB_LEN) {
      slab = new Int32Array(SLAB_LEN);
      slabs.push(slab);
      slabOff = 0;
    }
    const off = slabOff;
    slabOff += len;
    return off;
  };

  let D = -1;
  let endIdx = -1;
  const maxD = n + m;
  for (let d = 0; d <= maxD; d++) {
    const len = d + 1;
    const off = allocRow(len);
    rowSlab.push(slabs.length - 1);
    rowOff.push(off);
    const row = slab;
    if (d === 0) {
      let x = 0;
      while (x < n && x < m && oldIds[x] === newIds[x]) x++;
      row[off] = x;
      if (x >= n && x >= m) {
        D = 0;
        endIdx = 0;
        break;
      }
      continue;
    }
    const prev = slabs[rowSlab[d - 1]];
    const prevOff = rowOff[d - 1];
    // idx = 0 (k = -d): insertion only, from the previous row's first entry.
    let k = -d;
    {
      const pi = prev[prevOff];
      let x = -1;
      if (pi >= 0 && pi - k <= m) {
        x = pi;
        const yLim = m + k;
        while (x < n && x < yLim && oldIds[x] === newIds[x - k]) x++;
      }
      row[off] = x;
      if (x >= n && x - k >= m) {
        D = d;
        endIdx = 0;
        break;
      }
    }
    // Middle diagonals 1..d-1: both candidates, deletion wins ties.
    let wp = off + 1;
    for (let idx = 1; idx < d; idx++) {
      k += 2;
      const pd = prev[prevOff + idx - 1];
      let x = -1;
      if (pd >= 0 && pd < n) {
        const xDel = pd + 1;
        const pi = prev[prevOff + idx];
        if (pi >= 0 && pi - k <= m) x = xDel >= pi ? xDel : pi;
        else x = xDel;
      } else {
        const pi = prev[prevOff + idx];
        if (pi >= 0 && pi - k <= m) x = pi;
      }
      if (x >= 0) {
        const yLim = m + k;
        while (x < n && x < yLim && oldIds[x] === newIds[x - k]) x++;
      }
      row[wp++] = x;
      if (x >= n && x - k >= m) {
        D = d;
        endIdx = idx;
        break;
      }
    }
    if (D >= 0) break;
    // idx = d (k = d): deletion only, from the previous row's last entry.
    k = d;
    {
      const pd = prev[prevOff + d - 1];
      let x = -1;
      if (pd >= 0 && pd < n) {
        x = pd + 1;
        const yLim = m + k;
        while (x < n && x < yLim && oldIds[x] === newIds[x - k]) x++;
      }
      row[off + d] = x;
      if (x >= n && x - k >= m) {
        D = d;
        endIdx = d;
      }
    }
  }
  if (D < 0) throw new Error('diff-speed: the search ended without reaching both ends');

  // ---- backtrack: rebuild the script from the trace ----
  // rev holds [kind, count] pairs in reverse chronological order.
  const rev = [];
  let d = D;
  let idx = endIdx;
  let x = n;
  let y = m;
  while (d > 0) {
    const k = 2 * idx - d;
    const prev = slabs[rowSlab[d - 1]];
    const prevOff = rowOff[d - 1];
    let delValid = false;
    let insValid = false;
    let xDel = -1;
    let xIns = -1;
    if (idx > 0) {
      const pd = prev[prevOff + idx - 1];
      if (pd >= 0 && pd < n) {
        delValid = true;
        xDel = pd + 1;
      }
    }
    if (idx < d) {
      const pi = prev[prevOff + idx];
      if (pi >= 0 && pi - k <= m) {
        insValid = true;
        xIns = pi;
      }
    }
    const isDel = delValid && (!insValid || xDel >= xIns);
    const xPre = isDel ? xDel : xIns;
    const yPre = xPre - k;
    const snake = x - xPre;
    if (snake > 0) rev.push([KEEP, snake]);
    if (isDel) {
      rev.push([DEL, 1]);
      x = xPre - 1;
      y = yPre;
      idx = idx - 1;
    } else {
      rev.push([INS, 1]);
      x = xPre;
      y = yPre - 1;
    }
    d--;
  }
  // Row 0's snake, from (0, 0) to (x, y): all kept lines.
  if (x > 0) rev.push([KEEP, x]);

  // Reverse and merge consecutive runs of the same kind.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const [kind, count] = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A patch line: its op, the line, a newline, and '%' on a line of its own when the line had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** makefun-diff 1.0.0's answer for one case's input: its own patch of { old, new }, as one JSON string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff-speed: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Fast path: identical texts are the header alone.
  if (oldText === newText) {
    const n = countLines(oldText);
    return `${FORMAT} old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }

  const a = splitLines(oldText);
  const b = splitLines(newText);
  const N = a.length;
  const M = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < N && prefix < M && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < N - prefix && suffix < M - prefix && a[N - 1 - suffix] === b[M - 1 - suffix]) suffix++;
  const n = N - prefix - suffix;
  const m = M - prefix - suffix;

  // The middle edit script, as merged runs.
  let mid;
  if (n === 0) {
    mid = m > 0 ? [{ kind: INS, count: m }] : [];
  } else if (m === 0) {
    mid = [{ kind: DEL, count: n }];
  } else {
    // Canonicalize the trimmed lines to Int32 ids (bijection, 0% collision).
    const ids = new Map();
    let nextId = 0;
    const oldIds = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const line = a[prefix + i];
      let id = ids.get(line);
      if (id === undefined) {
        id = nextId++;
        ids.set(line, id);
      }
      oldIds[i] = id;
    }
    const newIds = new Int32Array(m);
    for (let i = 0; i < m; i++) {
      const line = b[prefix + i];
      let id = ids.get(line);
      if (id === undefined) {
        id = nextId++;
        ids.set(line, id);
      }
      newIds[i] = id;
    }
    mid = myersRuns(oldIds, newIds, n, m);
  }

  // The full script: kept prefix, middle, kept suffix.
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  pushRun(KEEP, prefix);
  for (const r of mid) pushRun(r.kind, r.count);
  pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DEL) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most MERGE_GAP kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= MERGE_GAP) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${N} new=${M} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, N - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}
