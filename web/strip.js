'use strict';

// Replace large weights in MLIR text with short placeholders, streaming (text can arrive in chunks of any size).
// - dense<...> with more than minChars characters inside -> dense_resource<stripped_HASH>
//   (HASH is of the contents, so identical weights stay identical and changed ones still show in a diff)
// - {-# dialect_resources ... #-} blob sections are removed.
// Small attributes such as strides = dense<2> are kept.
const TEXT = 0, DENSE = 1, RES = 2;
const isWord = c => /[A-Za-z0-9_]/.test(c);

class WeightStripper {
  constructor(minChars = 64) {
    this.min = minChars;
    this.mode = TEXT;
    this.carry = '';   // unscanned tail that may hold the start of "dense<" or "{-#"
    this.prev = '';    // last character emitted, for the word-boundary check
    this.weights = 0; this.sections = 0; this.removedChars = 0;
  }

  feed(chunk) {
    const s = this.carry + chunk, out = [];
    this.carry = '';
    let i = 0;
    const emit = t => { if (t) { out.push(t); this.prev = t[t.length - 1]; } };
    while (i < s.length) {
      if (this.mode === TEXT) {
        let d = s.indexOf('dense<', i);
        while (d >= 0 && isWord(d > 0 ? s[d - 1] : this.prev)) d = s.indexOf('dense<', d + 1);
        const r = s.indexOf('{-#', i);
        if (d < 0 && r < 0) {
          const safe = Math.max(i, s.length - 5);
          emit(s.slice(i, safe));
          this.carry = s.slice(safe);
          break;
        }
        if (r < 0 || (d >= 0 && d < r)) {
          emit(s.slice(i, d));
          Object.assign(this, { mode: DENSE, depth: 1, inStr: false, esc: false, buf: '', len: 0, hash: 0x811c9dc5 });
          i = d + 6;
        } else {
          emit(s.slice(i, r));
          this.mode = RES; this.sections++; this.removedChars += 3;
          i = r + 3;
        }
      } else if (this.mode === DENSE) {
        let k = i, closed = -1, h = this.hash;
        for (; k < s.length; k++) {
          const c = s.charCodeAt(k);
          if (this.inStr) {
            if (this.esc) this.esc = false;
            else if (c === 92) this.esc = true;
            else if (c === 34) this.inStr = false;
          } else if (c === 34) this.inStr = true;
          else if (c === 60) this.depth++;
          else if (c === 62 && --this.depth === 0) { closed = k; break; }
          h = Math.imul(h ^ c, 0x01000193);
        }
        this.hash = h;
        const stop = closed >= 0 ? closed : s.length;
        this.len += stop - i;
        if (this.buf.length <= this.min) this.buf += s.slice(i, Math.min(stop, i + this.min + 1 - this.buf.length));
        if (closed < 0) break;
        if (this.len > this.min) {
          emit(`dense_resource<stripped_${(h >>> 0).toString(16).padStart(8, '0')}>`);
          this.weights++; this.removedChars += this.len;
        } else emit(`dense<${this.buf}>`);
        this.mode = TEXT;
        i = closed + 1;
      } else {
        const j = s.indexOf('#-}', i);
        if (j < 0) {
          const safe = Math.max(i, s.length - 2);
          this.removedChars += safe - i;
          this.carry = s.slice(safe);
          break;
        }
        this.removedChars += j + 3 - i;
        this.mode = TEXT;
        i = j + 3;
      }
    }
    return out.join('');
  }

  end() {
    const rest = this.mode === TEXT ? this.carry : this.mode === DENSE ? 'dense<' + this.buf : '';
    this.carry = '';
    return rest;
  }
}

function stripWeights(text, minChars = 64) {
  const w = new WeightStripper(minChars);
  const out = w.feed(text) + w.end();
  return { text: out, weights: w.weights, sections: w.sections, removedChars: w.removedChars };
}

if (typeof module !== 'undefined') module.exports = { stripWeights, WeightStripper };
