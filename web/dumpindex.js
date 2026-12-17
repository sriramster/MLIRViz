'use strict';
/* global parseDump, WeightStripper, RenumberHasher, opName */

// Large-dump support: index a dump File without holding its text, then read single snapshots on demand.

const HEADER_PREFIX = [...'// -----// IR Dump '].map(c => c.charCodeAt(0));
const OPTIONS_PREFIX = '// Pass options: ';
const HEAD_BYTES = 4096; // enough of each line to recognise a header and read it whole
let MAX_TEXT_BYTES = 256 * 1048576; // larger snapshots are only shown with weights stripped (browser string limits)

function startsWith(buf, len, prefix) {
  if (len < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (buf[i] !== prefix[i]) return false;
  return true;
}

/**
 * Scan a File in chunks. Returns snapshots with header fields (as parseDump gives), byte range [start, end),
 * passOptions, `ops` (op name -> count, see ops.js), and `hash`: a hash of the non-blank body lines, so equal IR gets equal hashes;
 * with `renumber`, also `renumberHash`: the same ignoring value/block/#alias numbering (see RenumberHasher in ssa.js;
 * it makes indexing IR text several times slower, so it is only computed when asked for).
 * onProgress(bytesDone, total) is called per chunk; isCancelled() lets a newer load abort this one.
 */
async function indexDump(file, onProgress = () => {}, isCancelled = () => false, renumber = false) {
  const dec = new TextDecoder();
  const head = new Uint8Array(HEAD_BYTES);
  const snapshots = [];
  let cur = null, pos = 0, pending = true;
  let lineStart = 0, headLen = 0, lineLen = 0, lineHash = 0;
  const ren = renumber ? new RenumberHasher() : null;

  const finishLine = () => {
    const blank = lineLen === 0 || (lineLen === 1 && head[0] === 13);
    if (startsWith(head, headLen, HEADER_PREFIX)) {
      const parsed = parseDump(dec.decode(head.subarray(0, headLen)));
      if (parsed.length === 1) {
        if (cur) { cur.end = lineStart; if (ren) cur.renumberHash = ren.total; }
        if (ren) ren.reset();
        const { ir, ...meta } = parsed[0]; // eslint-disable-line no-unused-vars
        cur = { ...meta, start: lineStart, end: file.size, hash: 0x811c9dc5, ops: new Map(), first: true };
        snapshots.push(cur);
        return;
      }
    }
    if (!cur) return;
    if (cur.first && dec.decode(head.subarray(0, Math.min(headLen, OPTIONS_PREFIX.length))) === OPTIONS_PREFIX) {
      cur.passOptions = dec.decode(head.subarray(OPTIONS_PREFIX.length, headLen)).trimEnd() + (lineLen > HEAD_BYTES ? '…' : '');
    } else if (!blank) {
      cur.hash = Math.imul(cur.hash ^ lineHash, 0x01000193);
      const op = opName(head, headLen);
      if (op) cur.ops.set(op, (cur.ops.get(op) || 0) + 1);
    }
    cur.first = false;
  };

  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (isCancelled()) { reader.cancel(); return null; }
    for (let a = 0; a < value.length;) {
      if (pending) { lineStart = pos + a; headLen = 0; lineLen = 0; lineHash = 0x811c9dc5; pending = false; }
      const nl = value.indexOf(10, a), e = nl < 0 ? value.length : nl;
      const n = Math.min(e - a, HEAD_BYTES - headLen);
      if (n > 0) { head.set(value.subarray(a, a + n), headLen); headLen += n; }
      let h = lineHash;
      for (let i = a; i < e; i++) h = Math.imul(h ^ value[i], 0x01000193);
      lineHash = h;
      lineLen += e - a;
      if (ren) ren.feed(value, a, nl < 0 ? e : nl + 1);
      if (nl < 0) break;
      finishLine();
      pending = true;
      a = nl + 1;
    }
    pos += value.length;
    onProgress(pos, file.size);
  }
  if (!pending) { if (ren) ren.endLine(); finishLine(); }
  if (cur && ren) cur.renumberHash = ren.total;
  for (const s of snapshots) delete s.first;
  return snapshots;
}

/** Body of one snapshot's text (header and pass-options lines removed), like parseDump's `ir`. */
function bodyOf(text) {
  if (text.includes('\r')) text = text.replace(/\r\n/g, '\n');
  let i = text.indexOf('\n');
  if (i < 0) return '\n';
  if (text.startsWith(OPTIONS_PREFIX, i + 1)) { const j = text.indexOf('\n', i + 1); i = j < 0 ? text.length : j; }
  return text.slice(i + 1).trim() + '\n';
}

/**
 * Read one snapshot's IR from the File. With strip, weights are stripped while streaming,
 * so snapshots larger than the browser's string limit can still be shown.
 * Returns { ir, weights } (weights = number stripped).
 */
async function readSnapshot(file, snap, strip) {
  const blob = file.slice(snap.start, snap.end);
  if (!strip) {
    if (blob.size > MAX_TEXT_BYTES) {
      throw new Error(`this snapshot is ${Math.round(blob.size / 1048576)} MB, too large to show as text. Turn on "Strip weights".`);
    }
    return { ir: bodyOf(await blob.text()), weights: 0 };
  }
  const dec = new TextDecoder(), w = new WeightStripper(), parts = [];
  let size = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    const t = done ? w.feed(dec.decode()) + w.end() : w.feed(dec.decode(value, { stream: true }));
    size += t.length;
    if (size > MAX_TEXT_BYTES) { reader.cancel(); throw new Error('this snapshot is too large to show even with weights stripped.'); }
    parts.push(t);
    if (done) break;
  }
  return { ir: bodyOf(parts.join('')), weights: w.weights };
}

if (typeof module !== 'undefined') module.exports = { indexDump, readSnapshot, bodyOf };
