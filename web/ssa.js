'use strict';

// Diffing that ignores SSA renumbering (%207 -> %138), plus a check that the matched lines still use the same values.

const NAME = /[%^][A-Za-z0-9_$.-]+/g;           // %0, %cst_12, %arg0, %in_5, ^bb3 (the #1 of %0#1 and :2 of %0:2 stay as text)
const ALIAS_DEF = /^(#[A-Za-z_][\w$.-]*) = (.*)$/; // #map3 = affine_map<...>
const ALIAS_USE = /#[A-Za-z_][\w$.-]*/g;
const RESULTS = /^\s*%[\w$.-]+(?::\d+)?(?:\s*,\s*%[\w$.-]+(?::\d+)?)*\s+=\s/; // "%0, %1 = " / "%0:2 = "

/** Drop the numbering from a name, keep its stem: %207 -> %, %cst_12 -> %cst, %c1_i32_7 -> %c1_i32, %arg3 -> %arg, ^bb3 -> ^bb. */
function stem(name) {
  if (name[0] === '^') return name.replace(/\d+$/, '');
  const id = name.slice(1).replace(/_\d+$/, '');
  if (/^\d+$/.test(id)) return '%';
  if (/^arg\d+$/.test(id)) return '%arg';
  return '%' + id;
}

/**
 * Comparison keys for diffing: names reduced to stems, and #aliases replaced by what they stand for,
 * so renumbered names and aliases compare equal. Only for comparing; show the original lines.
 */
function normalizeLines(lines) {
  const alias = new Map();
  for (const l of lines) { const m = ALIAS_DEF.exec(l); if (m) alias.set(m[1], m[2]); }
  return lines.map(l => l.replace(ALIAS_USE, x => alias.get(x) ?? x).replace(NAME, stem));
}

/** Names on a line, in order, each marked if the line defines it. */
function names(line) {
  const res = RESULTS.exec(line), label = /^\s*\^/.test(line);
  return [...line.matchAll(NAME)].map(m => {
    const end = m.index + m[0].length, rest = line.slice(end);
    const def = (res && end <= res[0].length) ||                // result: "%0 = ..."
      /^:\s/.test(rest) ||                                      // argument: "%arg0: i32", "^bb0(%in: f32"
      /^\s=\s/.test(rest) ||                                    // "scf.for %arg5 = ...", "iter_args(%arg6 = ...)"
      (label && m.index === line.indexOf('^'));                 // block label at line start
    return { name: m[0], def };
  });
}

/**
 * Given diff ops over normalizeLines keys, return the indices of '=' ops whose lines use a different value
 * than the old/new name pairing so far implies (e.g. an operand now points elsewhere, or operands swapped).
 * A definition sets the pairing; a use checks it. Names reused in sibling regions are re-paired at each definition.
 */
function findConflicts(a, b, ops) {
  const pair = new Map(); // old name -> new name
  const out = new Set();
  ops.forEach((o, k) => {
    if (o.t === '-') { for (const n of names(a[o.a])) if (n.def) pair.delete(n.name); return; }
    if (o.t !== '=') return;
    const x = names(a[o.a]), y = names(b[o.b]);
    if (x.length !== y.length) return;
    let bad = false;
    x.forEach((n, i) => {
      const w = y[i].name;
      if (n.def || !pair.has(n.name)) pair.set(n.name, w);
      else if (pair.get(n.name) !== w) bad = true;
    });
    if (bad) out.add(k);
  });
  return out;
}

/*
 * Hash for the pass list: equal for two snapshots exactly when they differ only in value, block and #alias numbering.
 * Unlike normalizeLines it is exact: every name becomes stem + a number given in order of definition, so a use
 * pointing at a different value still changes the hash. Fed raw bytes in any chunks, so the indexer can run it
 * while scanning a GB file. `total` folds the hashes of non-blank lines; indentation, CR and `//` lines
 * are ignored. Lines starting with `#name = ` define aliases; a use of one hashes as the alias's text.
 */
const FNV = 0x811c9dc5, PRIME = 0x01000193, ALIAS_CAP = 1 << 20;
const isNameByte = c => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c === 46 || c === 45;
const isAliasStart = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const DEF_AFTER = [': ', ' = ']; // "%arg0: i32", "scf.for %i = ..."
const STEMS = new Map(); // name -> hash of its stem, cached
// Bytes that need more than plain hashing: \n \r # % ^ =
const SPECIAL = new Uint8Array(256); for (const c of [10, 13, 35, 37, 94, 61]) SPECIAL[c] = 1;

class RenumberHasher {
  constructor() { this.reset(); }
  reset() { this.ids = new Map(); this.aliases = new Map(); this.next = 0; this.total = FNV; this.newLine(); }
  newLine() {
    this.h = FNV; this.content = false; this.started = false; this.indented = false;
    this.mode = 0;      // 0 normal, 1 skip (comment), 2 alias definition, 3 saw a leading '/'
    this.lead = false;  // line starts with '%': names before '=' are definitions
    this.label = false; // line starts with '^': its first name is a block definition
    this.tok = ''; this.kind = 0; // 0 none, 1 value/block name, 2 #alias name, 3 just saw '#'
    this.pend = null; this.look = ''; // a name waiting on what follows to know if it is a definition
    this.raw = ''; this.hRaw = FNV;   // alias-definition line text
  }
  add(s) {
    let h = this.h;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), PRIME);
    this.h = h; this.content = true;
  }
  name(tok, def) { // a definition gets a new number, unless the name was used before it (forward reference to a block)
    let n = this.ids.get(tok); // { id, def: defined yet, st: hash of the stem }
    if (n === undefined) {
      let st = STEMS.get(tok);
      if (st === undefined) {
        if (STEMS.size > 1e5) STEMS.clear();
        st = FNV; for (const ch of stem(tok)) st = Math.imul(st ^ ch.charCodeAt(0), PRIME);
        STEMS.set(tok, st);
      }
      n = { id: ++this.next, def: false, st };
      this.ids.set(tok, n);
    } else if (def && n.def) n.id = ++this.next;
    if (def) n.def = true;
    const h = Math.imul(this.h ^ n.st, PRIME);
    this.h = Math.imul(h ^ n.id, PRIME); this.content = true;
  }
  endName(c) { // c ends the name being read; returns true if c was used up
    const tok = this.tok, kind = this.kind;
    this.tok = ''; this.kind = 0;
    if (kind === 2) { this.add(this.aliases.get(tok) ?? tok); return false; }
    if (this.lead || this.label) { this.label = false; this.name(tok, true); return false; }
    if (c < 0) { this.name(tok, false); return false; }
    this.pend = tok; this.look = '';
    this.step(c);
    return true;
  }
  decide(def) {
    const look = this.look;
    this.name(this.pend, def); this.pend = null; this.look = '';
    for (let i = 0; i < look.length; i++) this.step(look.charCodeAt(i));
  }
  endLine() {
    if (this.mode === 2) {
      const m = this.raw.length < ALIAS_CAP && ALIAS_DEF.exec(this.raw);
      if (m) {
        const v = m[2].trim().replace(ALIAS_USE, x => this.aliases.get(x) ?? x);
        this.aliases.set(m[1], v);
        this.h = FNV; this.add('#=' + v);
      } else { this.h = this.hRaw; this.content = true; }
    } else {
      if (this.kind === 3) this.add('#');
      else if (this.kind) this.endName(-1);
      if (this.pend !== null) { this.decide(false); if (this.kind) this.endName(-1); }
    }
    if (this.content) this.total = Math.imul(this.total ^ this.h, PRIME);
    this.newLine();
  }
  step(c) {
    if (c === 13) return;
    if (c === 10) { this.endLine(); return; }
    if (this.mode === 1) return;
    if (this.mode === 2) {
      if (this.raw.length < ALIAS_CAP) this.raw += String.fromCharCode(c);
      this.hRaw = Math.imul(this.hRaw ^ c, PRIME);
      return;
    }
    if (this.pend !== null) {
      const l = this.look += String.fromCharCode(c);
      if (DEF_AFTER.includes(l)) this.decide(true);
      else if (!DEF_AFTER.some(d => d.startsWith(l))) this.decide(false);
      return;
    }
    if (this.kind === 3) {
      if (isAliasStart(c)) { this.kind = 2; this.tok = '#' + String.fromCharCode(c); return; }
      this.kind = 0; this.add('#');
    } else if (this.kind) {
      if (isNameByte(c)) { this.tok += String.fromCharCode(c); return; }
      if (this.endName(c)) return;
    }
    if (!this.started) {
      if (c === 32 || c === 9) { this.indented = true; return; }
      this.started = true;
      if (c === 47) { this.mode = 3; return; }
      if (c === 35 && !this.indented) { this.mode = 2; this.raw = '#'; this.hRaw = Math.imul(FNV ^ 35, PRIME); return; }
      if (c === 37) this.lead = true;
      if (c === 94) this.label = true;
    } else if (this.mode === 3) {
      if (c === 47) { this.mode = 1; return; }
      this.mode = 0; this.add('/');
    }
    if (c === 37 || c === 94) { this.kind = 1; this.tok = String.fromCharCode(c); return; }
    if (c === 35) { this.kind = 3; return; }
    if (c === 61) this.lead = false;
    this.h = Math.imul(this.h ^ c, PRIME); this.content = true;
  }
  /** Feed bytes u8[a, e). The common cases are handled inline; everything else goes through step(). */
  feed(u8, a = 0, e = u8.length) {
    for (let i = a; i < e; i++) {
      const c = u8[i];
      if (this.mode === 0 && this.started && this.pend === null) {
        if (this.kind === 0) { // run of ordinary bytes
          let h = this.h, j = i;
          while (j < e && !SPECIAL[u8[j]]) h = Math.imul(h ^ u8[j++], PRIME);
          if (j > i) { this.h = h; this.content = true; }
          if (j >= e) return;
          i = j;
          this.step(u8[i]);
          continue;
        } else if (this.kind === 1) {
          if (isNameByte(c)) {
            let j = i, t = this.tok;
            while (j < e && isNameByte(u8[j])) t += String.fromCharCode(u8[j++]);
            this.tok = t; i = j - 1;
            continue;
          }
          if (!this.lead && !this.label && i + 2 < e) { // the bytes that decide "definition?" are in this chunk
            const tok = this.tok;
            this.tok = ''; this.kind = 0;
            this.name(tok, (c === 58 && u8[i + 1] === 32) || (c === 32 && u8[i + 1] === 61 && u8[i + 2] === 32));
            i--; // now handle c itself
            continue;
          }
        }
      } else if (this.mode === 1) {
        const nl = u8.indexOf(10, i);
        if (nl < 0 || nl >= e) return;
        i = nl; this.step(10);
        continue;
      }
      this.step(c);
    }
  }
}

/** renumberHash of a whole snapshot text (as parseDump's `ir`). */
function renumberHash(text) {
  const r = new RenumberHasher();
  r.feed(new TextEncoder().encode(text));
  r.endLine();
  return r.total;
}

if (typeof module !== 'undefined') module.exports = { normalizeLines, findConflicts, RenumberHasher, renumberHash };
