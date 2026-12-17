'use strict';
/* global buildTimeline, diffLines, normalizeLines, findConflicts, indexDump, readSnapshot, makeMatcher, searchDump, comparePasses,
   opLocations, locLeaves, parseLocQuery, matchingOps, followDump, parseOps, graphFor, layoutGraph, subgraph, neighbours, matchNodes, locLinks, opName, parseRules, ruleFor, RULE_COLOURS, lineMap, traceLine, anchorKey,
   parseOverlay, opValue */

const CONTEXT = 3;          // unchanged lines kept around each change; longer runs are folded
const SHOW_CHARS = 2000;    // longer lines are cut on screen (the diff still compares them whole)
const CACHE_ENTRIES = 4, CACHE_CHARS = 520e6; // room for two of the largest showable snapshots (MAX_TEXT_BYTES each): a diff, or a pin trace step, reads each once
const $ = id => document.getElementById(id);
let file = null, snaps = [], rows = [], selected = -1, loadToken = 0, viewToken = 0;
// found: result of the find box: { matcher, counts } for text, or { counts, follow: { leaves, names, fused, op } } for a loc: query.
let found = null, findToken = 0;
// Comparison with a second dump B (A is file/snaps/rows): { file, snaps, rows, cache, pairs }; cmpSel = selected pair.
let cmp = null, cmpSel = -1, cmpToken = 0;
const cache = new Map(); // `${snapshotIndex}|${strip}` -> { ir, weights }

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const mb = n => (n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0) + ' MB';
const message = html => { $('view').innerHTML = `<div id="drop"><p>${html}</p></div>`; };

// keep: pass index to show after loading (used when re-indexing the same file), else the first changed pass.
async function openFile(f, keep = -1) {
  const token = ++loadToken;
  closeCompare();
  $('compare').disabled = true;
  file = f; snaps = []; rows = []; selected = -1; cache.clear();
  pins = []; pinAt.clear(); pinMaps.clear(); graphFocus = null;
  found = null; findToken++; $('findinfo').textContent = '';
  renderList();
  message(`Indexing <b>${esc(f.name)}</b>…`);
  let last = 0;
  const progress = (done, total) => {
    if (Date.now() - last < 100) return;
    last = Date.now();
    $('filename').textContent = `Indexing ${f.name}… ${Math.floor(100 * done / total)}% (${mb(done)} of ${mb(total)})`;
  };
  let index;
  try {
    index = await indexDump(f, progress, () => token !== loadToken, $('ssa').checked);
  } catch (err) {
    if (token === loadToken) { $('filename').textContent = ''; message(`Could not read <b>${esc(f.name)}</b>: ${esc(String(err))}`); }
    return;
  }
  if (!index || token !== loadToken) return;
  snaps = index;
  addTotals(snaps);
  rows = timeline();
  if (rows.length === 0) {
    $('filename').textContent = '';
    message(`No <code>// -----// IR Dump …</code> headers found in <b>${esc(f.name)}</b>.<br>Is it the stderr output of <code>--mlir-print-ir-after-all</code>?`);
    return;
  }
  summarize();
  $('compare').disabled = false;
  select(keep >= 0 ? keep : Math.max(rows.findIndex(r => r.changed), 0));
  if ($('find').value) runFind();
}

// Rows for the pass list; "changed" ignores renumbering when the checkbox is on.
const timeline = () => buildTimeline(snaps, $('ssa').checked ? s => s.renumberHash : undefined);
const summarize = () => {
  if (!cmp) {
    $('filename').textContent = `${file.name} (${mb(file.size)}) — ${rows.length} passes, ${rows.filter(r => r.changed).length} changed the IR`;
    return;
  }
  const n = st => cmp.pairs.filter(p => p.status === st).length, first = cmp.pairs.findIndex(p => p.status === 'differs');
  $('filename').textContent = `A: ${file.name} · B: ${cmp.file.name} — ${cmp.pairs.length} passes, ${n('differs')} differ` +
    (first >= 0 ? ` (first: ${first + 1})` : '') + (n('onlyA') ? `, ${n('onlyA')} only in A` : '') + (n('onlyB') ? `, ${n('onlyB')} only in B` : '');
};
const addTotals = list => { for (const sn of list) { sn.opTotal = 0; for (const n of sn.ops.values()) sn.opTotal += n; } };

// src: which dump to read (A by default, or a comparison's B).
async function getIR(index, src = { file, snaps, cache }) {
  const { cache } = src, strip = $('strip').checked, key = `${index}|${strip}`;
  if (cache.has(key)) return cache.get(key);
  const v = await readSnapshot(src.file, src.snaps[index], strip);
  cache.set(key, v);
  let total = 0;
  for (const x of cache.values()) total += x.ir.length;
  for (const [k, x] of cache) {
    if (cache.size <= 1 || (cache.size <= CACHE_ENTRIES && total <= CACHE_CHARS)) break;
    cache.delete(k); total -= x.ir.length;
  }
  return v;
}

// Indices shown in the list: passes, or pairs when comparing ("Hide unchanged" hides pairs that are the same).
function visible() {
  if (cmp) return cmp.pairs.map((p, k) => k).filter(k => !$('hide').checked || cmp.pairs[k].status !== 'same' || k === cmpSel);
  return rows.map((r, i) => i).filter(i => !$('hide').checked || rows[i].changed || i === selected);
}

function renderList() {
  $('scopenote').hidden = !snaps.some(s => s.opName) && !cmp?.snaps.some(s => s.opName);
  if (cmp) { renderCompareList(); return; }
  $('passes').innerHTML = visible().map(i => {
    const r = rows[i];
    const tags = (r.failed ? '<span class="tag failed">failed</span>' : '') + (found?.follow ? followTags(r) : findTags(r)) +
      (!r.changed ? '<span class="tag">no change</span>' : '') + (!r.hasBase ? '<span class="tag">first</span>' : '');
    return `<li data-i="${i}" class="${i === selected ? 'sel' : ''} ${r.changed ? '' : 'unchanged'}" title="${esc(r.passArg)}">` +
      `<div><span class="name">${i + 1}. ${esc(r.passName)}</span>${tags}</div><div class="meta">${esc(r.anchor)}</div></li>`;
  }).join('');
  renderChart();
}

function findTags(r) {
  if (!found) return '';
  const c = found.counts[r.index], b = r.hasBase ? found.counts[r.baseIndex] : c;
  return c && !b ? `<span class="tag hit">appears (${c})</span>` : !c && b ? '<span class="tag hit">gone</span>'
    : c ? `<span class="tag">${c} line${c > 1 ? 's' : ''}</span>` : '';
}

// Tags for a followed op: created / gone / what it became / fused, else how many ops carry the location.
function followTags(r) {
  const f = found.follow, c = found.counts[r.index], b = r.hasBase ? found.counts[r.baseIndex] : null;
  if (!c) return b ? '<span class="tag hit">gone</span>' : '';
  const now = f.names[r.index], was = r.hasBase ? f.names[r.baseIndex] : null;
  const list = n => esc(n.length > 2 ? `${n.slice(0, 2).join(', ')} +${n.length - 2}` : n.join(', '));
  let t = '';
  if (b === 0) t += `<span class="tag hit" title="${esc(now.join(', '))}">created: ${list(now)}</span>`;
  else if (was && now.join() !== was.join()) t += `<span class="tag hit" title="${esc(now.join(', '))}">→ ${list(now)}</span>`;
  if (f.fused[r.index] && !(r.hasBase && f.fused[r.baseIndex])) t += '<span class="tag hit">fused</span>';
  return t || `<span class="tag" title="${esc(now.join(', '))}">${c} op${c > 1 ? 's' : ''}</span>`;
}

const num = n => n.toLocaleString('en-US');
const signed = n => (n > 0 ? '+' : '−') + num(Math.abs(n));

// Bar chart above the pass list: op count after each pass, for the selected pass's IR unit (anchor).
function renderChart() {
  const el = $('chart');
  if (selected < 0 || !rows.length) { el.innerHTML = ''; return; }
  const anchor = rows[selected].anchor, idx = rows.map((r, i) => i).filter(i => rows[i].anchor === anchor);
  const total = i => snaps[rows[i].index].opTotal;
  const W = $('side').clientWidth - 20, H = 64, max = Math.max(1, ...idx.map(total));
  const slot = W / idx.length, bw = Math.max(0.5, Math.min(24, slot >= 4 ? slot - 2 : slot));
  const bars = idx.map((i, k) => {
    const r = rows[i], v = total(i), w = i === selected ? Math.max(2, bw) : bw, x = k * slot + (slot - w) / 2, h = Math.max(v ? 1 : 0, v / max * H), y = H - h;
    const rad = Math.min(4, w / 2, h);
    const d = h ? `M${x},${H}V${y + rad}Q${x},${y} ${x + rad},${y}H${x + w - rad}Q${x + w},${y} ${x + w},${y + rad}V${H}Z` : '';
    const delta = r.hasBase ? v - snaps[r.baseIndex].opTotal : 0;
    const tip = `${i + 1}. ${r.passName}: ${num(v)} ops` + (delta ? ` (${signed(delta)})` : '');
    return `<g class="hit${i === selected ? ' sel' : ''}" data-i="${i}"><title>${esc(tip)}</title>` +
      `<rect x="${k * slot}" y="0" width="${slot}" height="${H}" fill="transparent"/><path class="bar" d="${d}"/></g>`;
  }).sort((a, b) => a.includes(' sel"') - b.includes(' sel"')).join(''); // selected bar drawn last, on top
  el.innerHTML = `<div class="cap"><span>Ops after each pass${idx.length < rows.length ? ' (this IR unit)' : ''}</span>` +
    `<span>max ${num(max)}</span></div>` +
    `<svg width="${W}" height="${H + 1}" role="img" aria-label="Bar chart: number of ops after each pass">${bars}` +
    `<line class="axis" x1="0" x2="${W}" y1="${H + 0.5}" y2="${H + 0.5}"/></svg>`;
}

// "ops 907 → 704 (−203): tensor.empty −162 · linalg.fill −41" from snapshot `before` (or null) to `after`.
function opsDelta(before, after) {
  if (!before) return `ops ${num(after.opTotal)}`;
  const names = new Set([...before.ops.keys(), ...after.ops.keys()]);
  const d = [...names].map(n => [n, (after.ops.get(n) || 0) - (before.ops.get(n) || 0)]).filter(x => x[1])
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : 1));
  const total = after.opTotal - before.opTotal;
  const item = ([n, v]) => `${esc(n)} <span class="${v > 0 ? 'stat-add' : 'stat-del'}">${signed(v)}</span>`;
  const SHOW = 8;
  return `ops ${num(before.opTotal)} → ${num(after.opTotal)}` + (total ? ` (${signed(total)})` : '') +
    (d.length ? ': ' + d.slice(0, SHOW).map(item).join(' · ') : ' — same op counts') +
    (d.length > SHOW ? ` · <span title="${esc(d.slice(SHOW).map(([n, v]) => `${n} ${signed(v)}`).join('\n'))}">${d.length - SHOW} more…</span>` : '');
}

// Turn diff ops into side-by-side rows: [{l: lineIdx|null, r: lineIdx|null, eq: bool, flag?: true}]
// '=' ops listed in `flagged` (matching lines that now use different values) become non-equal flagged rows.
function sideBySide(ops, flagged) {
  const out = [];
  let dels = [], adds = [];
  const flush = () => {
    for (let k = 0; k < Math.max(dels.length, adds.length); k++)
      out.push({ l: k < dels.length ? dels[k] : null, r: k < adds.length ? adds[k] : null, eq: false });
    dels = []; adds = [];
  };
  ops.forEach((o, k) => {
    if (o.t === '-') dels.push(o.a);
    else if (o.t === '+') adds.push(o.b);
    else { flush(); out.push(flagged.has(k) ? { l: o.a, r: o.b, eq: false, flag: true } : { l: o.a, r: o.b, eq: true }); }
  });
  flush();
  return out;
}

// One line of IR as HTML: cut if very long, with "Find in all passes" matches marked.
const show = s => {
  const t = s.length > SHOW_CHARS ? s.slice(0, SHOW_CHARS) : s;
  let html = '', p = 0;
  if (found?.matcher) for (const [a, b] of found.matcher.ranges(t)) { html += esc(t.slice(p, a)) + `<mark>${esc(t.slice(a, b))}</mark>`; p = b; }
  html += esc(t.slice(p));
  return s.length > SHOW_CHARS ? html + `<span class="cut"> … ${(s.length - SHOW_CHARS).toLocaleString()} more characters</span>` : html;
};

// Start following the op on line `line` (0-based) of `text` (one side of the diff).
function followLine(text, line) {
  const r = opLocations(text).find(o => o.start === line || o.end === line);
  const say = m => { $('findinfo').textContent = m; };
  if (!r) return say(`Line ${line + 1} is not the first or last line of an op. Click the line number of an op.`);
  if (!r.loc) return say(`This ${r.op} has no location. Make the dump with --mlir-print-debuginfo to follow ops.`);
  const leaves = locLeaves(r.loc);
  if (!leaves.length) return say(`This ${r.op} has an unknown location, so it can't be followed.`);
  followOp = r.op;
  $('find').value = 'loc:' + leaves.join(' ');
  runFind();
}
let followOp = null; // name of the op whose line was clicked, for the "Following …" line

async function runFollow(token, leaves, redraw) {
  const op = followOp;
  followOp = null;
  let last = 0;
  const progress = (done, total) => {
    if (Date.now() - last < 100) return;
    last = Date.now();
    $('findinfo').textContent = `Following… ${Math.floor(100 * done / total)}%`;
  };
  $('findinfo').textContent = 'Following…';
  let res;
  try {
    res = await followDump(file, snaps, leaves, progress, () => token !== findToken);
  } catch (err) {
    if (token === findToken) $('findinfo').textContent = `Could not follow: ${err.message || err}`;
    return;
  }
  if (!res || token !== findToken) return;
  found = { counts: res.counts, follow: { ...res, leaves } };
  const hits = rows.map((r, i) => i).filter(i => res.counts[rows[i].index] > 0);
  const link = i => `<a data-i="${i}">pass ${i + 1}</a>`;
  $('findinfo').innerHTML = `Following ${op ? esc(op) + ' at ' : ''}${esc(leaves.join(', '))}: ` + (hits.length
    ? `in ${hits.length} of ${rows.length} passes · first: ${link(hits[0])} · last: ${link(hits[hits.length - 1])}`
    : 'no op has this location.');
  redraw();
}

async function runFind() {
  const token = ++findToken, q = $('find').value;
  found = null;
  $('findinfo').textContent = '';
  const redraw = () => { renderList(); reselect(); };
  if (!q || !snaps.length) { redraw(); return; }
  const leaves = parseLocQuery(q);
  if (leaves) { runFollow(token, leaves, redraw); return; }
  let matcher;
  try { matcher = makeMatcher(q); } catch (err) { $('findinfo').textContent = `Not a valid regular expression: ${err.message}`; redraw(); return; }
  let last = 0;
  const progress = (done, total) => {
    if (Date.now() - last < 100) return;
    last = Date.now();
    $('findinfo').textContent = `Searching… ${Math.floor(100 * done / total)}%`;
  };
  $('findinfo').textContent = 'Searching…';
  let counts;
  try {
    counts = await searchDump(file, snaps, matcher, progress, () => token !== findToken);
  } catch (err) {
    if (token === findToken) $('findinfo').textContent = `Search failed: ${err.message || err}`;
    return;
  }
  if (!counts || token !== findToken) return;
  found = { matcher, counts };
  const hits = rows.map((r, i) => i).filter(i => counts[rows[i].index] > 0);
  const link = i => `<a data-i="${i}">pass ${i + 1}</a>`;
  $('findinfo').innerHTML = hits.length
    ? `In ${hits.length} of ${rows.length} passes · first: ${link(hits[0])} · last: ${link(hits[hits.length - 1])}`
    : 'No matches.';
  redraw();
}

// Side-by-side diff of two snapshot texts ({ ir }), with unchanged runs folded.
function diffTable(before, after) {
  const a = before.ir ? before.ir.replace(/\n$/, '').split('\n') : [];
  const b = after.ir.replace(/\n$/, '').split('\n');
  const ssa = $('ssa').checked;
  const ops = ssa ? diffLines(normalizeLines(a), normalizeLines(b)) : diffLines(a, b);
  // Lines of the followed op (first and last line of each matching op), per side.
  const trail = text => {
    const set = new Set();
    if (found?.follow && text) for (const r of matchingOps(opLocations(text), found.follow.leaves)) { set.add(r.start); set.add(r.end); }
    return set;
  };
  const ta = trail(before.ir), tb = trail(after.ir);
  const sbs = sideBySide(ops, ssa ? findConflicts(a, b, ops) : new Set());
  const added = sbs.filter(x => x.r !== null && !x.eq && !x.flag).length, removed = sbs.filter(x => x.l !== null && !x.eq && !x.flag).length;
  const flagged = sbs.filter(x => x.flag).length;

  // Keep rows within CONTEXT of a change; fold the rest.
  const keep = new Uint8Array(sbs.length);
  sbs.forEach((x, k) => {
    if (!x.eq) for (let c = Math.max(0, k - CONTEXT); c <= Math.min(sbs.length - 1, k + CONTEXT); c++) keep[c] = 1;
  });
  const line = x => {
    const cl = x.eq ? '' : x.flag ? 'flag' : 'del', cr = x.eq ? '' : x.flag ? 'flag' : 'add';
    return `<tr><td class="n ${x.l !== null ? cl : ''}">${x.l !== null ? x.l + 1 : ''}</td>` +
      `<td class="code ${x.l !== null ? cl : ''}${ta.has(x.l) ? ' trail' : ''}">${x.l !== null ? show(a[x.l]) : ''}</td>` +
      `<td class="n ${x.r !== null ? cr : ''}">${x.r !== null ? x.r + 1 : ''}</td>` +
      `<td class="code ${x.r !== null ? cr : ''}${tb.has(x.r) ? ' trail' : ''}">${x.r !== null ? show(b[x.r]) : ''}</td></tr>`;
  };
  let html = '';
  const folds = [];
  for (let k = 0; k < sbs.length;) {
    if (keep[k]) { html += line(sbs[k++]); continue; }
    let e = k; while (e < sbs.length && !keep[e]) e++;
    folds.push(sbs.slice(k, e));
    html += `<tr class="fold" data-f="${folds.length - 1}"><td colspan="4">⋯ ${e - k} unchanged lines (click to expand)</td></tr>`;
    k = e;
  }
  const stats = ` — <span class="stat-add">+${added}</span> <span class="stat-del">−${removed}</span>` +
    (flagged ? ` <span class="stat-flag" title="Lines that match but now use a different value">~${flagged} rewired</span>` : '');
  return { html, folds, line, stats, empty: added + removed + flagged === 0, before: before.ir, after: after.ir };
}

// Show a diff under a header. title: HTML of the first header line; lines: further header lines (HTML).
// right: HTML for the right end of the first header line (the Diff | Graph switch).
function mountDiff(title, lines, t, right = '') {
  $('view').innerHTML = `<div id="viewhead"><div class="vh1"><span>${title}${t.stats}</span>${right}</div>` +
    lines.filter(Boolean).map(l => `<div class="opts">${l}</div>`).join('') +
    `</div><table class="diff"><colgroup><col class="n"><col><col class="n"><col></colgroup><tbody>${t.html}</tbody></table>`;
  $('view').scrollTop = 0;
  // With a search on, scroll to its first match on a changed line.
  $('view').querySelector('td.add mark, td.del mark, td.flag mark, td.trail')?.scrollIntoView({ block: 'center' });
  // Click a line number to follow that op through the passes (not while comparing: the find box is hidden then).
  if (!cmp) $('view').querySelector('table.diff').addEventListener('click', e => {
    const td = e.target.closest('td.n');
    if (!td || !td.textContent) return;
    followLine(td.cellIndex === 0 ? t.before : t.after, Number(td.textContent) - 1);
  });
  $('view').querySelectorAll('tr.fold').forEach(tr => tr.addEventListener('click', () => {
    tr.outerHTML = t.folds[Number(tr.dataset.f)].map(t.line).join('');
  }));
}

const NUMBERING_ONLY = 'Only value or #map numbering differs. Untick "Ignore renumbering" to see it.';
const passTitle = (n, r) => `<b>${n}. ${esc(r.passName)}</b> (${esc(r.passArg)})${r.failed ? ' <span class="tag failed">failed</span>' : ''}` +
  ` — <span style="font-family:var(--mono)">${esc(r.anchor)}</span>`;
const stripNote = (before, after) => ($('strip').checked ? `Weights stripped in this view: ${before.weights} before, ${after.weights} after.` : '');

function renderDiff(i, before, after) {
  if (viewMode !== 'diff') { renderGraph(i, before, after); return; }
  const r = rows[i], t = diffTable(before, after);
  mountDiff(passTitle(i + 1, r), [
    opsDelta(r.hasBase ? snaps[r.baseIndex] : null, snaps[r.index]),
    r.passOptions && esc(r.passOptions),
    !r.hasBase ? 'First snapshot of this IR unit: there is no earlier IR to compare with, so everything shows as added.'
      : !r.changed ? (snaps[r.baseIndex].hash !== snaps[r.index].hash ? NUMBERING_ONLY : 'This pass did not change the IR.')
      : $('ssa').checked && t.empty ? NUMBERING_ONLY : '',
    stripNote(before, after),
  ], t, modeSwitch());
}

// ---- Graph view ----

let viewMode = 'diff';    // 'diff', 'graph' (the function after the pass) or 'pair' (before and after, side by side)
let graphFunc = null;     // @name of the function drawn, kept across passes
let graphPath = [];       // op ids (after the pass) of the region ops opened inside it (reset when the pass changes)
let graphPass = -1;
const modeSwitch = () => `<span class="modes">${[['diff', 'Diff'], ['graph', 'Graph'], ['pair', 'Before/after']].map(([m, l]) =>
  `<button type="button" data-mode="${m}" class="${viewMode === m ? 'on' : ''}">${l}</button>`).join('')}</span>`;

// What the pass changed, per line. stateB (lines of after): 1 = added, 2 = rewired (same text, different values);
// stateA (lines of before): 1 = removed, 2 = rewired; lineAB: before line -> after line for lines the diff kept;
// removed: how many op lines it removed.
function changes(before, after) {
  const a = before.ir ? before.ir.replace(/\n$/, '').split('\n') : [], b = after.ir.replace(/\n$/, '').split('\n');
  const ssa = $('ssa').checked, ops = ssa ? diffLines(normalizeLines(a), normalizeLines(b)) : diffLines(a, b);
  const flagged = ssa ? findConflicts(a, b, ops) : new Set(), enc = new TextEncoder();
  const stateB = new Uint8Array(b.length), stateA = new Uint8Array(a.length), lineAB = new Map();
  let removed = 0;
  ops.forEach((o, k) => {
    if (o.t === '+') stateB[o.b] = 1;
    else if (o.t === '-') { stateA[o.a] = 1; const x = enc.encode(a[o.a].slice(0, 4096)); if (opName(x, x.length)) removed++; }
    else { lineAB.set(o.a, o.b); if (flagged.has(k)) { stateB[o.b] = 2; stateA[o.a] = 2; } }
  });
  return { stateB, stateA, lineAB, removed };
}

const G = { W: 170, H: 38, HG: 26, VG: 56 }; // node size and gaps, px
const PIN_MARK = `<g class="pinmark" transform="translate(${G.W - 14},4)"><title>Pinned</title><circle cx="5" cy="5" r="5"/><path d="M5 2.5v5M2.5 5h5"/></g>`;
const GRAPH_STEP = 5; // most ops one click reveals on each side, so a value used everywhere doesn't flood the view

let overlay = null;       // loaded data: { name, values, file, bad } (parseOverlay + file name)
let colourBy = 'change';  // graph box colour: 'change' (what the pass did), 'rules' (colour rules) or 'data' (the overlay)
const RULES_KEY = 'mlirviz.rules';
let rulesText = '';
try { rulesText = localStorage.getItem(RULES_KEY) || ''; } catch { /* storage blocked: rules last for this page only */ }
let colourRules = parseRules(rulesText).rules;
let rulesOpen = false;    // the rules editor is showing
const fmtNum = v => String(Number(v.toPrecision(3)));
const gcut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const graphShownBy = new Map(); // pass|region|renumber|side -> node indices on screen, so going back keeps what was opened
const graphViews = new Map();   // same key -> pan/zoom of that pane
let graphSel = null;            // { side: 'A' | 'B', k } selected node
let graphRedraw = null;         // redraws the current graph (for Escape)

const valueText = v => `${overlay.name}: ${fmtNum(v.value)} (from ${v.keys.join(' + ')})`;

// Header line for data colouring: how much of the data and of the graph matched.
function overlaySummary(recs, vals, nOps) {
  if (!recs.some(x => x.loc && x.loc !== 'unknown')) {
    return 'This snapshot has no source locations, so the data matches nothing. Make the dump with --mlir-print-debuginfo.';
  }
  const used = new Set();
  for (const x of recs) { const v = x.loc && opValue(locLeaves(x.loc), overlay.values, overlay.byName); if (v) v.keys.forEach(k => used.add(k)); }
  const unused = overlay.values.size - used.size;
  return `${esc(overlay.name)} from ${esc(overlay.file)}: ${vals.filter(Boolean).length} of ${nOps} ops here have a value` +
    (unused ? ` · ${unused} of ${overlay.values.size} data rows match no op in this snapshot` : '') +
    (overlay.bad ? ` · ${overlay.bad} unreadable line${overlay.bad > 1 ? 's' : ''}` : '') +
    (overlay.ambiguous.size ? ` · ${overlay.ambiguous.size} location${overlay.ambiguous.size > 1 ? 's' : ''} not matched by file name ` +
      `because the data has that file name in more than one folder (e.g. ${esc([...overlay.ambiguous][0])})` : '') + '.';
}

/**
 * One side's graph: the ops of `text`, the region `path` (op ids) inside function graphFunc, and per op node its
 * change status (`names`: class for state 1 and 2), find/follow hit and overlay value.
 */
function sideGraph(ops, text, state, names, path, needLocs = false) {
  const fn = ops.find(o => o.op === 'func.func' && o.children.length && o.name === graphFunc);
  if (!fn) return null;
  const scope = path.length ? path[path.length - 1] : fn.id, g = graphFor(ops, scope);
  const status = o => (state[o.start] ? names[state[o.start]]
    : o.end > o.start && state.subarray(o.start + 1, o.end + 1).some(x => x) ? 'inside' : '');
  const recs = (overlay || found?.follow || needLocs) ? opLocations(text) : null;
  const trail = found?.follow ? new Set(matchingOps(recs, found.follow.leaves).map(o => o.start)) : null;
  const hit = o => (found?.matcher ? found.matcher.test(o.line) : trail ? trail.has(o.start) : false);
  const locAt = recs ? new Map(recs.map(x => [x.start, x.loc])) : null;
  const vals = colourBy === 'data' && overlay ? g.nodes.map(n => (n.kind === 'op' && locAt.get(n.op.start)
    ? opValue(locLeaves(locAt.get(n.op.start)), overlay.values, overlay.byName) : null)) : [];
  const nOps = g.nodes.filter(n => n.kind === 'op').length, nChanged = g.nodes.filter(n => n.kind === 'op' && status(n.op)).length;
  const leaves = k => { const n = g.nodes[k], l = n.kind === 'op' && locAt.get(n.op.start); return l ? locLeaves(l) : []; };
  return { ops, fn, scope, g, status, hit, recs, vals, nOps, nChanged, leaves };
}

// Draws the shown part of side S into pane `box`, with pan (drag, wheel) and zoom (ctrl/⌘ + wheel). `view` keeps the
// pan/zoom across redraws; view.keep = { k, x, y } pins node k at that pane position, view.center = k centres it.
// cls(k): extra classes per node. on: { click(k, moreSide), blank(), dbl(k) }. Returns { zoom(f), fit(), pos(k) }.
function drawPane(box, side, S, shown, view, cls, label, on) {
  const { g, vals } = S, sg = subgraph(g, shown), L = layoutGraph(sg.idx.length, sg.edges);
  const minX = Math.min(0, ...L.x), X = p => (L.x[p] - minX) * (G.W + G.HG), Y = p => L.rank[p] * (G.H + G.VG);
  const width = (Math.max(0, ...L.x) - minX + 1) * (G.W + G.HG), height = (Math.max(0, ...L.rank) + 1) * (G.H + G.VG);
  const edges = sg.edges.map(([a, b]) => {
    const x1 = X(a) + G.W / 2, y1 = Y(a) + G.H, x2 = X(b) + G.W / 2, y2 = Y(b);
    return `<path d="M${x1},${y1}C${x1},${y1 + G.VG / 2} ${x2},${y2 - G.VG / 2} ${x2},${y2 - 3}" marker-end="url(#arrow-${side})"/>`;
  }).join('');
  const badge = (side2, n) => {
    const y = side2 === 'in' ? -17 : G.H + 3, text = `+${n} ${side2 === 'in' ? 'input' : 'user'}${n > 1 ? 's' : ''}`, w = 9 + text.length * 6.2;
    return `<g class="more" data-side="${side2}" transform="translate(${(G.W - w) / 2},${y})"><title>Show ${n} hidden ` +
      `${side2 === 'in' ? 'op(s) feeding this one' : 'op(s) using its results'}</title><rect width="${w}" height="14" rx="7"/>` +
      `<text x="${w / 2}" y="10.5">${text}</text></g>`;
  };
  const nodes = sg.idx.map((k, p) => {
    const n = g.nodes[k], o = n.op;
    const name = n.kind === 'input' ? n.label : o.op;
    const sub = n.kind === 'input' ? (n.arg ? 'argument' : 'from outside')
      : [o.results.join(', '), o.children.length ? `${o.children.length} op${o.children.length > 1 ? 's' : ''} inside` : ''].filter(Boolean).join(' · ');
    const tip = (n.kind === 'input' ? n.label : `line ${o.start + 1}: ${gcut(o.line.trim(), 400)}`) + (vals[k] ? `\n${valueText(vals[k])}` : '');
    return `<g class="node ${cls(k)}" data-n="${k}" transform="translate(${X(p)},${Y(p)})"><title>${esc(tip)}</title>` +
      `<rect width="${G.W}" height="${G.H}" rx="6"/><text x="8" y="15" class="op">${esc(gcut(name, 24))}</text>` +
      `<text x="8" y="30" class="res">${esc(gcut(sub, 23))}</text>` +
      (/\bpinned\b/.test(cls(k)) ? PIN_MARK : '') +
      (sg.hiddenIn[p] ? badge('in', sg.hiddenIn[p]) : '') + (sg.hiddenOut[p] ? badge('out', sg.hiddenOut[p]) : '') + '</g>';
  }).join('');
  box.innerHTML = (label ? `<div class="glabel">${label}</div>` : '') +
    `<svg role="img" aria-label="Op graph${label ? `, ${label}` : ''}"><defs><marker id="arrow-${side}" viewBox="0 0 8 8" refX="7" refY="4" ` +
    `markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L8,4L0,8z"/></marker></defs>` +
    `<g class="gview"><g class="edges">${edges}</g>${nodes}</g></svg>`;

  const vg = box.querySelector('.gview'), W = box.clientWidth, H = box.clientHeight;
  const at = k => { const p = sg.idx.indexOf(k); return p < 0 ? null : { x: X(p), y: Y(p) }; };
  // First draw: readable size (view.center, set with the start op, scrolls to it).
  if (view.s === undefined) { view.s = Math.min(1, Math.max(0.85, (W - 40) / width)); view.tx = (W - width * view.s) / 2; view.ty = 28; }
  if (view.keep) { const q = at(view.keep.k); if (q) { view.tx = view.keep.x - q.x * view.s; view.ty = view.keep.y - q.y * view.s; } }
  if (view.center !== undefined) { const q = at(view.center); if (q) { view.tx = W / 2 - (q.x + G.W / 2) * view.s; view.ty = H / 3 - q.y * view.s; } }
  delete view.keep; delete view.center;
  const apply = () => vg.setAttribute('transform', `translate(${view.tx},${view.ty}) scale(${view.s})`);
  const zoom = (f, cx = W / 2, cy = H / 2) => {
    const ns = Math.min(3, Math.max(0.05, view.s * f));
    view.tx = cx - (cx - view.tx) * ns / view.s; view.ty = cy - (cy - view.ty) * ns / view.s; view.s = ns; apply();
  };
  const fit = () => {
    view.s = Math.min(1, Math.max(0.05, Math.min((W - 40) / width, (H - 48) / height))); view.tx = (W - width * view.s) / 2; view.ty = 28; apply();
  };
  apply();
  box.addEventListener('wheel', e => {
    e.preventDefault();
    const rc = box.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY / 300), e.clientX - rc.left, e.clientY - rc.top);
    else { view.tx -= e.deltaX; view.ty -= e.deltaY; apply(); }
  }, { passive: false });
  let drag = null;
  box.addEventListener('pointerdown', e => { if (e.button === 0) drag = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false }; });
  box.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    view.tx = drag.tx + dx; view.ty = drag.ty + dy; apply();
  });
  box.addEventListener('pointerup', () => { setTimeout(() => { drag = null; }); });
  box.addEventListener('click', e => {
    if (drag?.moved) return;
    const el = e.target.closest('.node');
    if (!el) on.blank(); else on.click(Number(el.dataset.n), e.target.closest('.more')?.dataset.side);
  });
  box.addEventListener('dblclick', e => { const el = e.target.closest('.node'); if (el) on.dbl(Number(el.dataset.n)); });
  return { zoom, fit, pos: k => { const q = at(k); return q && { x: view.tx + q.x * view.s, y: view.ty + q.y * view.s }; } };
}

// ---- Pinned ops ----

let pins = [];               // { id, snap (snapshot pinned in), line (its first line there), label, anchor }
let pinSeq = 0;
const pinAt = new Map();     // pin|snapshot|renumber|strip -> { line, lost (snapshot index where it is absent), viaLoc, other }
const pinMaps = new Map();   // snapA|snapB|renumber|strip -> lineMap (a few kept: they hold two numbers per line)
let graphFocus = null;       // { snap, line }: op to select and centre after the next draw
const pinPending = new Set();
const pinKey = (pin, snap) => `${pin.id}|${snap}|${$('ssa').checked}|${$('strip').checked}`;
const chainOf = anchor => snaps.map((x, k) => k).filter(k => anchorKey(snaps[k]) === anchor);
const passOf = snap => rows.findIndex(x => x.index === snap);

async function pinMap(a, b) {
  const key = `${a}|${b}|${$('ssa').checked}|${$('strip').checked}`;
  if (!pinMaps.has(key)) {
    const [x, y] = await Promise.all([getIR(a), getIR(b)]);
    pinMaps.set(key, lineMap(x.ir, y.ir, $('ssa').checked));
    while (pinMaps.size > 8) pinMaps.delete(pinMaps.keys().next().value);
  }
  return pinMaps.get(key);
}

// Where pin `pin` is in snapshot `snap`, carried along the snapshots of its IR unit (see pins.js).
async function resolvePin(pin, snap) {
  if (anchorKey(snaps[snap]) !== pin.anchor) return { line: -1, other: true };
  const chain = chainOf(pin.anchor), from = chain.indexOf(pin.snap), to = chain.indexOf(snap);
  const r = await traceLine(from, pin.line, to, k => pinMap(chain[k], chain[k + 1]), async k => (await getIR(chain[k])).ir);
  return { line: r.line, lost: r.lostAt >= 0 ? chain[r.lostAt] : -1, back: to < from, viaLoc: r.viaLoc };
}

// Resolves every pin in the given snapshots that isn't known yet, then calls done() once if anything was computed.
function resolvePins(snapList, done) {
  const todo = pins.flatMap(p => snapList.filter(x => x >= 0 && !pinAt.has(pinKey(p, x))).map(x => [p, x]))
    .filter(([p, x]) => !pinPending.has(pinKey(p, x)));
  if (!todo.length) return;
  todo.forEach(([p, x]) => pinPending.add(pinKey(p, x)));
  Promise.all(todo.map(async ([p, x]) => {
    try { pinAt.set(pinKey(p, x), await resolvePin(p, x)); } catch (e) { pinAt.set(pinKey(p, x), { line: -1, error: e.message }); }
    pinPending.delete(pinKey(p, x));
  })).then(done);
}

// The function as an op graph, shown a few ops at a time: it starts at the first op the pass changed with its direct
// inputs and users; clicking an op shows its neighbours, "+N" badges show what is still hidden. In 'pair' mode the
// graph before the pass is drawn on the left, its ops linked to their twins on the right through the line diff.
function renderGraph(i, before, after) {
  const r = rows[i], pair = viewMode === 'pair';
  if (graphPass !== i) { graphPath = []; graphPass = i; graphShownBy.clear(); graphViews.clear(); graphSel = null; }
  const textB = after.ir.replace(/\n$/, ''), opsB = parseOps(textB), funcs = opsB.filter(o => o.op === 'func.func' && o.children.length);
  const head = (lines, tools) => {
    $('view').innerHTML = `<div id="viewhead"><div class="vh1"><span>${passTitle(i + 1, r)}</span>${modeSwitch()}</div>` +
      lines.filter(Boolean).map(l => `<div class="opts">${l}</div>`).join('') + (tools ? `<div class="gtools">${tools}</div>` : '') + '</div>';
  };
  if (!funcs.length) { graphRedraw = null; head(['No function with a body in this snapshot, so there is no graph to draw.']); return; }
  const ch = changes(before, after);
  if (!funcs.some(f => f.name === graphFunc)) { // default: the function holding the first change, else the first one
    const k = ch.stateB.findIndex(x => x);
    graphFunc = (funcs.find(f => k >= f.start && k <= f.end) || funcs[0]).name;
  }
  graphPath = graphPath.filter(id => opsB[id] && opsB[id].children.length);
  const B = sideGraph(opsB, textB, ch.stateB, ['', 'added', 'rewired'], graphPath, pair);
  const redraw = () => renderGraph(i, before, after);
  graphRedraw = redraw;

  // The before side: same function, and the twins of the regions opened on the right.
  let A = null, why = '';
  if (pair) {
    const textA = (before.ir || '').replace(/\n$/, '');
    if (!textA) why = 'No snapshot of this IR unit before this pass.';
    else {
      const opsA = parseOps(textA), lineBA = new Map([...ch.lineAB].map(([a, b]) => [b, a]));
      const pathA = graphPath.map(id => opsA.find(o => o.start === lineBA.get(opsB[id].start))?.id);
      if (pathA.some(id => id === undefined || !opsA[id].children.length)) why = 'The region opened on the right is new in this pass.';
      else A = sideGraph(opsA, textA, ch.stateA, ['', 'removed', 'rewired'], pathA, true);
      if (!A && !why) why = `No function ${esc(graphFunc)} before this pass.`;
    }
  }
  const twins = A ? matchNodes(A.g, B.g, ch.lineAB) : { ab: new Map(), ba: new Map() };
  // Ops the pass rewrote (no twin) are linked by source location instead, possibly several to one.
  const links = A ? locLinks(A.g, B.g, twins, A.leaves, B.leaves) : { ab: new Map(), ba: new Map() };
  const sides = { A, B }, other = s => (s === 'A' ? 'B' : 'A'), twin = (s, k) => (s === 'A' ? twins.ab : twins.ba).get(k);
  const byLoc = (s, k) => (s === 'A' ? links.ab : links.ba).get(k) || [];
  const linked = (s, k) => { const t = twin(s, k); return [...(t !== undefined ? [t] : []), ...byLoc(s, k)]; };

  // Overlay values share one scale across both sides.
  const data = colourBy === 'data' && overlay, ruled = colourBy === 'rules' && colourRules.length > 0;
  const ruleOf = (S, k) => { const n = S.g.nodes[k]; return n.kind === 'op' ? ruleFor(colourRules, n.op.op, n.op.line) : -1; };
  const vmax = Math.max(0, ...[...B.vals, ...(A ? A.vals : [])].map(v => (v ? v.value : 0)));
  const bin = v => (vmax > 0 ? Math.min(4, Math.floor(Math.max(0, v) / vmax * 5)) : 0);

  // Which nodes are on screen. After: the hottest op (data colouring), else the first changed op, else the first
  // match, else the first op. Before: the twins of those, plus removed ops next to them.
  const key = `${i}|${B.scope}|${$('ssa').checked}`;
  const near = (g, k, side, pick = () => true) => neighbours(g, k, side).filter(pick)
    .sort((a, b) => Math.abs(a - k) - Math.abs(b - k)).slice(0, GRAPH_STEP);
  if (!graphShownBy.has(key + '|B')) {
    const g = B.g, ops = n => n.kind === 'op';
    let start = data ? B.vals.reduce((b, v, k) => (v && (b < 0 || v.value > B.vals[b].value) ? k : b), -1) : -1;
    if (start < 0) start = g.nodes.findIndex(n => ops(n) && B.status(n.op));
    if (start < 0) start = g.nodes.findIndex(n => ops(n) && B.hit(n.op));
    if (start < 0) start = g.nodes.findIndex(ops);
    graphShownBy.set(key + '|B', new Set(start < 0 ? [] : [start, ...near(g, start, 'in'), ...near(g, start, 'out')]));
    if (start >= 0) for (const m of ['graph', 'pair']) graphViews.set(`${key}|B|${m}`, { center: start });
  }
  if (A && !graphShownBy.has(key + '|A')) {
    const g = A.g, set = new Set([...graphShownBy.get(key + '|B')].flatMap(k => linked('B', k)));
    const removed = v => g.nodes[v].kind === 'op' && A.status(g.nodes[v].op) === 'removed';
    for (const k of [...set]) near(g, k, 'both', removed).forEach(v => set.add(v));
    if (!set.size) {
      let start = g.nodes.findIndex(n => n.kind === 'op' && A.status(n.op));
      if (start < 0) start = g.nodes.findIndex(n => n.kind === 'op');
      if (start >= 0) [start, ...near(g, start, 'in'), ...near(g, start, 'out')].forEach(v => set.add(v));
    }
    graphShownBy.set(key + '|A', set);
    const first = [...set].sort((a, b) => a - b), c = first.find(k => removed(k)) ?? first[0];
    if (c !== undefined) graphViews.set(`${key}|A|pair`, { center: c });
  }
  const shown = s => graphShownBy.get(`${key}|${s}`);
  const viewOf = s => { // pan/zoom per pane, kept apart for Graph and Before/after (different widths)
    const k = `${key}|${s}|${viewMode}`;
    if (!graphViews.has(k)) graphViews.set(k, {});
    return graphViews.get(k);
  };
  if (graphSel && !sides[graphSel.side]) graphSel = null;

  // Pins: resolve them in the two snapshots shown; when done, refresh the pins bar and marks (refreshPins, below).
  // Pinned ops are always on screen.
  const snapOf = { A: r.baseIndex, B: r.index };
  resolvePins(pair ? [r.baseIndex, r.index] : [r.index], () => { if (graphRedraw === redraw && $('graph')) refreshPins(); });
  const pinLines = s => new Set(pins.map(p => pinAt.get(pinKey(p, snapOf[s]))).filter(x => x && x.line >= 0).map(x => x.line));
  const pinnedK = {};
  for (const s of ['A', 'B']) {
    if (!sides[s]) continue;
    const lines = pinLines(s);
    pinnedK[s] = new Set(sides[s].g.nodes.flatMap((n, k) => (n.kind === 'op' && lines.has(n.op.start) ? [k] : [])));
    pinnedK[s].forEach(k => shown(s).add(k));
    if (graphFocus && graphFocus.snap === snapOf[s]) {
      const k = sides[s].g.nodes.findIndex(n => n.kind === 'op' && n.op.start === graphFocus.line);
      if (k >= 0) { shown(s).add(k); graphSel = { side: s, k }; viewOf(s).center = k; graphFocus = null; }
    }
  }
  if (graphFocus && graphFocus.snap === r.index) graphFocus = null; // not in this function or region after all

  // Pins bar: each pin's state in the snapshot after the pass; click to jump to it, or to the pass where it changed.
  const pinChip = p => {
    const x = pinAt.get(pinKey(p, r.index));
    let state, jump = '';
    if (!x) state = 'finding…';
    else if (x.error) state = `error: ${esc(x.error)}`;
    else if (x.other) state = 'in another IR unit';
    else if (x.line < 0) {
      const at = x.back ? chainOf(p.anchor)[chainOf(p.anchor).indexOf(x.lost) + 1] : x.lost, n = passOf(at);
      state = n >= 0 ? `<a data-pass="${n}">${x.back ? 'created' : 'gone'} in pass ${n + 1}</a>` : (x.back ? 'not created yet' : 'gone');
    } else {
      const o = opsB.find(q => q.start === x.line), st = o ? B.status(o) : '';
      state = (st === 'added' ? 'added here' : st ? 'changed here' : 'here') + (x.viaLoc ? ' · found by location' : '');
      jump = ` data-jump="${p.id}"`;
    }
    return `<span class="pin"><a${jump} title="${esc(p.label)}">${esc(gcut(p.label, 32))}</a> <span class="pstate">${state}</span>` +
      `<button type="button" data-unpin="${p.id}" title="Unpin">×</button></span>`;
  };

  const ruleCount = (S, j) => S.g.nodes.filter((n, k) => ruleOf(S, k) === j).length; // ops in this function or region
  const legend = ruled ? colourRules.map((r, j) => `<span class="lg rule r${r.slot}" title="${esc(r.text)}: ops matched ` +
    `${A ? 'before → after the pass' : 'here'}">${esc(gcut(r.pattern, 24))} (${A ? `${ruleCount(A, j)} → ` : ''}${ruleCount(B, j)})</span>`).join('')
    : data ? `<span class="lg nodata">no data</span><span class="lgscale">0 ${[0, 1, 2, 3, 4].map(b =>
    `<i class="h${b}"></i>`).join('')} ${esc(fmtNum(vmax))} ${esc(overlay.name)}</span>`
    : (pair ? '<span class="lg removed">removed</span>' : '') + '<span class="lg added">added</span><span class="lg rewired">rewired</span>' +
      '<span class="lg inside">changed inside</span><span class="lg input">input</span>';
  const count = S => `${[...shown(S === A ? 'A' : 'B')].filter(k => S.g.nodes[k].kind === 'op').length} of ${S.nOps} ops`;
  const crumbs = [`<a data-depth="0">${esc(B.fn.name)}</a>`, ...graphPath.map((id, d) =>
    `<a data-depth="${d + 1}">${esc(gcut((opsB[id].results[0] ? opsB[id].results[0] + ' = ' : '') + opsB[id].op, 40))}</a>`)].join(' › ');
  const back = graphPath.length ? '<button type="button" id="gback" title="Back to the enclosing region (Esc)">‹ Back</button>' : '';
  const pick = funcs.length > 1 ? `<select id="gfunc" aria-label="Function">${funcs.map(f =>
    `<option${f.name === graphFunc ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}</select>` : '';
  head([
    pins.length ? `<span class="pins"><b>Pinned:</b> <span id="gpins">${pins.map(pinChip).join('')}</span></span>` : '',
    opsDelta(r.hasBase ? snaps[r.baseIndex] : null, snaps[r.index]),
    !pair && ch.removed ? `Not drawn: ${ch.removed} op line${ch.removed > 1 ? 's' : ''} from before this pass that it removed or rewrote (this is the graph after the pass; "Before/after" shows them).` : '',
    pair && A ? `Click an op to show its neighbours and its match on the other side. An op whose line the pass changed shows as removed on the left and added on the right; ${links.ab.size + links.ba.size ? `here ${links.ab.size} before and ${links.ba.size} after are linked by source location` : 'with --mlir-print-debuginfo they are linked by source location'}.` : '',
    !r.hasBase && !data ? 'First snapshot of this IR unit: everything counts as added.' : '',
    data ? overlaySummary(B.recs, B.vals, B.nOps) : '',
  ], `${back}${pick}<span class="crumbs">${crumbs}</span>` +
    `<span class="gcount">showing ${A ? `${count(A)} before · ${count(B)} after` : count(B)}${B.nChanged ? ` · ${B.nChanged} changed` : ''}</span>` +
    `<span class="spacer"></span>${legend}` + (overlay || colourRules.length
      ? `<select id="gcolour" aria-label="Colour boxes by"><option value="change">Colour: change</option>` +
        (colourRules.length ? `<option value="rules"${ruled ? ' selected' : ''}>Colour: rules</option>` : '') +
        (overlay ? `<option value="data"${data ? ' selected' : ''}>Colour: ${esc(overlay.name)}</option>` : '') + '</select>' : '') +
    `<button type="button" id="grulesbtn" title="Colour ops by name or by a pattern on their line">Rules…</button>` + (overlay
      ? '<button type="button" id="gclear" title="Remove the loaded data">× data</button>'
      : '<button type="button" id="gload" title="Numbers per source location (CSV or JSON), e.g. profiler time">Load data…</button>') +
    '<button type="button" data-g="all">Show all</button><button type="button" data-g="reset">Reset</button>' +
    '<button type="button" data-z="in" title="Zoom in">+</button><button type="button" data-z="out" title="Zoom out">−</button>' +
    '<button type="button" data-z="fit">Fit</button>');

  const box = document.createElement('div');
  box.id = 'graph';
  if (pair) box.className = 'pair';
  box.innerHTML = (pair ? '<div class="gpane" data-side="A"></div>' : '') + '<div class="gpane" data-side="B"></div><div id="gdetail"></div>';
  $('view').appendChild(box);
  box.style.height = `${$('view').clientHeight - $('viewhead').offsetHeight}px`;

  // Selection and linking: a click reveals neighbours on its side and the twins of everything it revealed.
  const enter = id => { graphPath.push(id); graphSel = null; redraw(); };
  const panes = {};
  const on = s => ({
    click: (k, more) => {
      const S = sides[s], set = shown(s), add = more ? near(S.g, k, more, v => !set.has(v))
        : [...near(S.g, k, 'in', v => !set.has(v)), ...near(S.g, k, 'out', v => !set.has(v))];
      add.forEach(v => set.add(v));
      if (sides[other(s)]) for (const v of [k, ...add]) linked(s, v).forEach(t => shown(other(s)).add(t));
      const p = panes[s].pos(k);
      if (p) viewOf(s).keep = { k, ...p };
      const t = linked(s, k)[0];
      if (t !== undefined && sides[other(s)]) viewOf(other(s)).center = t;
      graphSel = { side: s, k };
      redraw();
    },
    blank: () => { graphSel = null; redraw(); },
    dbl: k => {
      const n = sides[s].g.nodes[k], id = s === 'B' ? n.op?.id : twin(s, k) !== undefined ? B.g.nodes[twin(s, k)].op?.id : undefined;
      if (n.kind === 'op' && n.op.children.length && id !== undefined) enter(id);
    },
  });
  const selected = s => (!graphSel ? [] : graphSel.side === s ? [graphSel.k] : linked(graphSel.side, graphSel.k));
  for (const s of pair ? ['A', 'B'] : ['B']) {
    const el = box.querySelector(`.gpane[data-side="${s}"]`), S = sides[s];
    const label = pair ? (s === 'A' ? 'Before the pass' : 'After the pass') : '';
    if (!S) { el.innerHTML = `<div class="glabel">${label}</div><p class="gempty">${why}</p>`; continue; }
    const cls = k => {
      const n = S.g.nodes[k], o = n.op;
      const sel = selected(s).includes(k);
      if (n.kind === 'input') return `input${sel ? ' sel' : ''}`;
      const rule = ruled ? ruleOf(S, k) : -1;
      const colour = ruled ? (rule >= 0 ? `rule r${colourRules[rule].slot}` : '')
        : data ? (S.vals[k] ? `heat h${bin(S.vals[k].value)}` : 'nodata') : S.status(o);
      return [colour, o.children.length ? 'region' : '', S.hit(o) ? 'found' : '', sel ? 'sel' : '', pinnedK[s].has(k) ? 'pinned' : ''].join(' ');
    };
    if (viewOf(s).s === undefined && selected(s).length) viewOf(s).center = selected(s)[0]; // new pane: show the selection
    panes[s] = drawPane(el, s, S, shown(s), viewOf(s), cls, label, on(s));
  }

  // Detail panel: the selected op's line, and its twin's.
  if (graphSel) {
    const line = (s, k) => {
      const S = sides[s], n = k === undefined ? null : S.g.nodes[k];
      const tag = pair ? `<b>${s === 'A' ? 'Before' : 'After'}:</b> ` : '';
      if (!n) return `${tag}<i>${s === 'A' ? 'no matching op before the pass (added, or its line changed and no op shares its source location)' : 'no matching op after the pass (removed, or its line changed and no op shares its source location)'}</i>`;
      if (n.kind === 'input') return `${tag}<b>${esc(n.label)}</b>: ${n.arg ? 'argument of this region' : 'value defined outside this region'}`;
      return `${tag}<b>line ${n.op.start + 1}</b> <code>${esc(gcut(n.op.line.trim(), 2000))}</code>` +
        (S.vals[k] ? ` <span class="gval">${esc(valueText(S.vals[k]))}</span>` : '');
    };
    const { side: s, k } = graphSel, t = twin(s, k), via = byLoc(s, k);
    const kB = s === 'B' ? k : t, nB = kB === undefined ? null : B.g.nodes[kB];
    const pairLines = s === 'A' ? [line('A', k), line('B', t)] : [line('A', t), line('B', k)];
    if (t === undefined && via.length) pairLines.splice(s === 'A' ? 1 : 0, 1); // no twin, but linked: skip "no matching op"
    const lines = !(pair && sides.A) ? [line('B', k)] : [...pairLines, ...(via.length
      ? [`<i>Same source location ${s === 'A' ? 'after' : 'before'} the pass${t === undefined ? ' (this op\'s line changed)' : ''}:</i>`,
        ...via.slice(0, 5).map(v => line(other(s), v)), via.length > 5 ? `<i>and ${via.length - 5} more</i>` : ''] : [])];
    const nSel = sides[s].g.nodes[k], isPinned = pinnedK[s].has(k);
    $('gdetail').innerHTML = lines.filter(Boolean).join('<br>') +
      (nB?.kind === 'op' && nB.op.children.length ? ` <button type="button" id="genter">Open its body (${nB.op.children.length} ops) ›</button>` : '') +
      (nSel.kind === 'op' ? ` <button type="button" id="gpin" title="Keep this op on screen and track it through the passes">${isPinned ? 'Unpin' : 'Pin'}</button>` : '');
    $('genter')?.addEventListener('click', () => enter(nB.op.id));
    $('gpin')?.addEventListener('click', () => {
      const line = nSel.op.start, snap = snapOf[s];
      if (isPinned) pins = pins.filter(p => pinAt.get(pinKey(p, snap))?.line !== line);
      else {
        const pin = { id: ++pinSeq, snap, line, label: `${nSel.op.results[0] ? nSel.op.results[0] + ' = ' : ''}${nSel.op.op}`, anchor: anchorKey(snaps[snap]) };
        pins.push(pin);
        pinAt.set(pinKey(pin, snap), { line, lost: -1, viaLoc: false });
      }
      redraw();
    });
  }

  $('viewhead').querySelectorAll('[data-z]').forEach(b => b.addEventListener('click', () => {
    for (const p of Object.values(panes)) { if (b.dataset.z === 'in') p.zoom(1.25); else if (b.dataset.z === 'out') p.zoom(0.8); else p.fit(); }
  }));
  $('viewhead').querySelectorAll('[data-g]').forEach(b => b.addEventListener('click', () => {
    for (const s of ['A', 'B']) {
      if (b.dataset.g === 'all' && sides[s]) graphShownBy.set(`${key}|${s}`, new Set(sides[s].g.nodes.keys()));
      if (b.dataset.g === 'reset') graphShownBy.delete(`${key}|${s}`);
      graphViews.delete(`${key}|${s}|${viewMode}`);
    }
    if (b.dataset.g === 'reset') graphSel = null;
    redraw();
  }));
  $('gback')?.addEventListener('click', () => { graphPath.pop(); graphSel = null; redraw(); });
  const bindPins = () => {
  $('viewhead').querySelectorAll('[data-unpin]').forEach(b => b.addEventListener('click', () => {
    pins = pins.filter(p => p.id !== Number(b.dataset.unpin)); redraw();
  }));
  $('viewhead').querySelectorAll('.pin [data-pass]').forEach(a => a.addEventListener('click', () => select(Number(a.dataset.pass))));
  $('viewhead').querySelectorAll('.pin [data-jump]').forEach(a => a.addEventListener('click', () => { // open its function and regions
    const p = pins.find(q => q.id === Number(a.dataset.jump)), line = pinAt.get(pinKey(p, r.index)).line;
    const o = opsB.find(q => q.start === line), chain = [];
    for (let u = o.parent; u !== null && opsB[u].op !== 'func.func'; u = opsB[u].parent) chain.unshift(u);
    const fn = (() => { let u = o.parent; while (u !== null && opsB[u].op !== 'func.func') u = opsB[u].parent; return u; })();
    if (fn === null) return;
    graphFunc = opsB[fn].name; graphPath = chain; graphFocus = { snap: r.index, line };
    redraw();
  }));
  };
  bindPins();

  // Pin results that arrive after drawing: mark the pinned ops and update the bar in place. Only a pinned op that is
  // not on screen yet needs a full redraw (parsing and diffing the snapshot again costs ~1 s on a 200 MB snapshot).
  const refreshPins = () => {
    let grow = false;
    for (const s of ['A', 'B']) {
      if (!panes[s]) continue;
      const lines = pinLines(s);
      sides[s].g.nodes.forEach((n, k) => {
        if (n.kind !== 'op' || !lines.has(n.op.start) || pinnedK[s].has(k)) return;
        pinnedK[s].add(k);
        if (!shown(s).has(k)) grow = true;
      });
    }
    if (grow) { redraw(); return; }
    for (const s of ['A', 'B']) {
      for (const k of panes[s] ? pinnedK[s] : []) {
        const el = box.querySelector(`.gpane[data-side="${s}"] .node[data-n="${k}"]`);
        if (el && !el.classList.contains('pinned')) { el.classList.add('pinned'); el.insertAdjacentHTML('beforeend', PIN_MARK); }
      }
    }
    if ($('gpins')) { $('gpins').innerHTML = pins.map(pinChip).join(''); bindPins(); }
  };
  $('viewhead').querySelectorAll('.crumbs a').forEach(a => a.addEventListener('click', () => {
    graphPath = graphPath.slice(0, Number(a.dataset.depth)); graphSel = null; redraw();
  }));
  $('gfunc')?.addEventListener('change', e => { graphFunc = e.target.value; graphPath = []; graphSel = null; redraw(); });
  $('gload')?.addEventListener('click', () => $('datafile').click());
  $('gclear')?.addEventListener('click', () => { overlay = null; colourBy = 'change'; redraw(); });
  $('gcolour')?.addEventListener('change', e => { colourBy = e.target.value; redraw(); });

  // Rules editor: a text box over the graph; Apply (or Ctrl/⌘+Enter) saves the rules and colours by them.
  $('grulesbtn').addEventListener('click', () => { rulesOpen = !rulesOpen; redraw(); });
  if (rulesOpen) {
    const ed = document.createElement('div');
    ed.id = 'grules';
    ed.innerHTML = '<label for="grulestext"><b>Colour rules</b>: one per line, <code>pattern colour</code>. The first matching rule wins.</label>' +
      `<textarea id="grulestext" spellcheck="false" rows="6" placeholder="linalg.generic red&#10;arith.* green&#10;/dense&lt;.*&gt;/ yellow">${esc(rulesText)}</textarea>` +
      '<div class="muted">Pattern: an op name, <code>*</code> matches anything (<code>linalg.*</code>); <code>/regex/</code> searches the op\'s whole line. ' +
      `Colours: ${RULE_COLOURS.map(c => `<span class="lg rule r${RULE_COLOURS.indexOf(c)}">${c}</span>`).join(' ')}. No colour: the next unused one.</div>` +
      '<div id="grulesmsg" class="muted"></div><div><button type="button" id="grulesapply">Apply</button> <button type="button" id="grulesclose">Close</button></div>';
    box.appendChild(ed);
    ['pointerdown', 'click', 'dblclick', 'wheel'].forEach(t => ed.addEventListener(t, e => e.stopPropagation()));
    const apply = () => {
      const text = $('grulestext').value, { rules, errors } = parseRules(text);
      if (errors.length) { $('grulesmsg').textContent = `Not applied: ${errors.join('; ')}`; return; }
      rulesText = text; colourRules = rules; colourBy = rules.length ? 'rules' : 'change'; rulesOpen = false;
      try { localStorage.setItem(RULES_KEY, text); } catch { /* storage blocked */ }
      redraw();
    };
    $('grulesapply').addEventListener('click', apply);
    $('grulesclose').addEventListener('click', () => { rulesOpen = false; redraw(); });
    $('grulestext').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); apply(); } });
    $('grulestext').focus();
  }
}

// ---- Comparing two dumps ----

function closeCompare() {
  cmp = null; cmpSel = -1; cmpToken++;
  document.body.classList.remove('comparing');
  $('compare').textContent = 'Compare with…';
}

// Index dump B and pair its passes with A's. keep: pair index to show afterwards.
async function openCompare(f, keep = -1) {
  closeCompare();
  const token = ++cmpToken, aToken = loadToken, ssa = $('ssa').checked;
  message(`Indexing <b>${esc(f.name)}</b> to compare…`);
  let last = 0;
  const progress = (done, total) => {
    if (Date.now() - last < 100) return;
    last = Date.now();
    $('filename').textContent = `Indexing ${f.name} (B)… ${Math.floor(100 * done / total)}% (${mb(done)} of ${mb(total)})`;
  };
  let index;
  try {
    index = await indexDump(f, progress, () => token !== cmpToken || aToken !== loadToken, ssa);
  } catch (err) {
    if (token === cmpToken) { summarize(); message(`Could not read <b>${esc(f.name)}</b>: ${esc(String(err))}`); }
    return;
  }
  if (!index || token !== cmpToken) return;
  addTotals(index);
  const rowsB = buildTimeline(index, ssa ? s => s.renumberHash : undefined);
  if (!rowsB.length) {
    summarize();
    message(`No <code>// -----// IR Dump …</code> headers found in <b>${esc(f.name)}</b>, so there is nothing to compare.`);
    return;
  }
  cmp = { file: f, snaps: index, rows: rowsB, cache: new Map(), pairs: [] };
  found = null; $('find').value = ''; $('findinfo').textContent = ''; // find works on one dump; hidden while comparing
  document.body.classList.add('comparing');
  $('compare').textContent = 'Close comparison';
  pairUp();
  const first = cmp.pairs.findIndex(p => p.status === 'differs');
  selectPair(keep >= 0 ? keep : Math.max(first >= 0 ? first : cmp.pairs.findIndex(p => p.status !== 'same'), 0));
}

function pairUp() {
  cmp.pairs = comparePasses(rows, snaps, cmp.rows, cmp.snaps, $('ssa').checked ? s => s.renumberHash : s => s.hash);
  summarize();
}

function renderCompareList() {
  $('chart').innerHTML = '';
  const first = cmp.pairs.findIndex(p => p.status === 'differs');
  $('passes').innerHTML = visible().map(k => {
    const p = cmp.pairs[k], r = p.a !== null ? rows[p.a] : cmp.rows[p.b];
    const tag = p.status === 'same' ? '<span class="tag">same</span>'
      : p.status === 'differs' ? `<span class="tag hit">${k === first ? 'first difference' : 'differs'}</span>`
      : `<span class="tag">only in ${p.status === 'onlyA' ? 'A' : 'B'}</span>`;
    const where = [p.a !== null ? `A ${p.a + 1}` : '', p.b !== null ? `B ${p.b + 1}` : ''].filter(Boolean).join(' · ');
    return `<li data-i="${k}" class="${k === cmpSel ? 'sel' : ''} ${p.status === 'same' ? 'unchanged' : ''}" title="${esc(r.passArg)}">` +
      `<div><span class="name">${k + 1}. ${esc(r.passName)}</span>${tag}</div><div class="meta">${esc(r.anchor)} — ${where}</div></li>`;
  }).join('');
}

async function selectPair(k) {
  if (!cmp || k < 0 || k >= cmp.pairs.length) return;
  cmpSel = k;
  renderList();
  document.querySelector('#passes li.sel')?.scrollIntoView({ block: 'nearest' });
  const token = ++viewToken, p = cmp.pairs[k], B = { file: cmp.file, snaps: cmp.snaps, cache: cmp.cache };
  const slow = setTimeout(() => token === viewToken && message(`Reading pass ${k + 1}…`), 150);
  try {
    let before, after;
    if (p.a !== null && p.b !== null) {
      [before, after] = await Promise.all([getIR(rows[p.a].index), getIR(cmp.rows[p.b].index, B)]);
    } else { // a pass that ran in one dump only: show what it changed there
      const r = p.a !== null ? rows[p.a] : cmp.rows[p.b], src = p.a !== null ? undefined : B;
      [before, after] = await Promise.all([r.baseIndex >= 0 ? getIR(r.baseIndex, src) : { ir: '', weights: 0 }, getIR(r.index, src)]);
    }
    if (token === viewToken) renderPairDiff(k, before, after);
  } catch (err) {
    if (token === viewToken) message(`Pass ${k + 1}: ${esc(err.message || String(err))}`);
  } finally {
    clearTimeout(slow);
  }
}

function renderPairDiff(k, before, after) {
  const p = cmp.pairs[k], t = diffTable(before, after);
  if (p.a === null || p.b === null) {
    const inA = p.a !== null, r = inA ? rows[p.a] : cmp.rows[p.b], d = inA ? { file, snaps } : cmp;
    mountDiff(passTitle(k + 1, r), [
      `This pass ran only in ${inA ? 'A' : 'B'} (${esc(d.file.name)}, pass ${(inA ? p.a : p.b) + 1}). Showing what it changed there.`,
      opsDelta(r.hasBase ? d.snaps[r.baseIndex] : null, d.snaps[r.index]),
      r.passOptions && esc(r.passOptions),
      stripNote(before, after),
    ], t);
    return;
  }
  const ra = rows[p.a], rb = cmp.rows[p.b], sa = snaps[ra.index], sb = cmp.snaps[rb.index];
  mountDiff(passTitle(k + 1, ra) + ' — A vs B', [
    `Left: A, ${esc(file.name)} pass ${p.a + 1} · Right: B, ${esc(cmp.file.name)} pass ${p.b + 1}`,
    opsDelta(sa, sb),
    ra.passOptions === rb.passOptions ? ra.passOptions && esc(ra.passOptions)
      : `Options differ. A: ${esc(ra.passOptions || '(none)')} · B: ${esc(rb.passOptions || '(none)')}`,
    p.status === 'same' ? (sa.hash !== sb.hash ? NUMBERING_ONLY : 'Same IR in A and B after this pass.')
      : $('ssa').checked && t.empty ? NUMBERING_ONLY : '',
    stripNote(before, after),
  ], t);
}

async function select(i) {
  if (i < 0 || i >= rows.length) return;
  selected = i;
  renderList();
  document.querySelector('#passes li.sel')?.scrollIntoView({ block: 'nearest' });
  const token = ++viewToken, r = rows[i];
  const slow = setTimeout(() => token === viewToken && message(`Reading pass ${i + 1}…`), 150);
  try {
    const [before, after] = await Promise.all([r.baseIndex >= 0 ? getIR(r.baseIndex) : { ir: '', weights: 0 }, getIR(r.index)]);
    if (token === viewToken) renderDiff(i, before, after);
  } catch (err) {
    if (token === viewToken) message(`Pass ${i + 1}: ${esc(err.message || String(err))}`);
  } finally {
    clearTimeout(slow);
  }
}

function step(dir) {
  const vis = visible(), pos = vis.indexOf(cmp ? cmpSel : selected);
  if (pos >= 0 && vis[pos + dir] !== undefined) (cmp ? selectPair : select)(vis[pos + dir]);
}
const reselect = () => (cmp ? selectPair(cmpSel) : selected >= 0 && select(selected));

$('find').addEventListener('keydown', e => { if (e.key === 'Enter') runFind(); });
$('find').addEventListener('input', e => { if (!e.target.value && (found || $('findinfo').textContent)) runFind(); });
$('findinfo').addEventListener('click', e => {
  const a = e.target.closest('[data-i]');
  if (a) select(Number(a.dataset.i));
});
$('chart').addEventListener('click', e => {
  const g = e.target.closest('[data-i]');
  if (g) select(Number(g.dataset.i));
});
$('datafile').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    overlay = { ...parseOverlay(await f.text()), file: f.name };
  } catch (err) {
    alert(`Could not read ${f.name}: ${err.message}`);
    return;
  }
  if (!overlay.values.size) { alert(`No location,value rows found in ${f.name}.`); overlay = null; return; }
  colourBy = 'data';
  graphShownBy.clear(); // restart each graph at the hottest op
  if (graphRedraw && $('graph')) graphRedraw();
});
window.addEventListener('resize', () => {
  const box = $('graph');
  if (box) box.style.height = `${$('view').clientHeight - $('viewhead').offsetHeight}px`;
});
$('view').addEventListener('click', e => {
  const b = e.target.closest('.modes [data-mode]');
  if (!b || cmp || b.dataset.mode === viewMode) return;
  viewMode = b.dataset.mode;
  reselect();
});
$('passes').addEventListener('click', e => {
  const li = e.target.closest('li');
  if (li) (cmp ? selectPair : select)(Number(li.dataset.i));
});
$('hide').addEventListener('change', renderList);
$('ssa').addEventListener('change', async () => {
  if (!file) return;
  // The renumbering-blind hash is only computed while the box is ticked: if it's missing, or a load is still
  // running with the old setting, index the file(s) again.
  const missing = d => !d.snaps.length || ($('ssa').checked && d.snaps[0].renumberHash === undefined);
  const B = cmp && { file: cmp.file, sel: cmpSel, again: missing(cmp) };
  if (missing({ snaps })) {
    await openFile(file, selected);
    if (B) openCompare(B.file, B.sel);
    return;
  }
  if (B && B.again) { openCompare(B.file, B.sel); return; }
  rows = timeline();
  if (cmp) { cmp.rows = buildTimeline(cmp.snaps, $('ssa').checked ? s => s.renumberHash : undefined); pairUp(); }
  summarize();
  reselect();
});
$('strip').addEventListener('change', () => {
  cache.clear(); // entries for the other mode can be hundreds of MB
  if (cmp) cmp.cache.clear();
  reselect();
});
$('compare').addEventListener('click', () => {
  if (cmp) { closeCompare(); summarize(); renderList(); reselect(); } else if (file) $('file2').click();
});
$('file2').addEventListener('change', e => {
  if (e.target.files[0] && file) openCompare(e.target.files[0]);
  e.target.value = '';
});
// Theme: '' follows the system; 'light'/'dark' force it via :root[data-theme]. Remembered per browser when storage works.
function setTheme(t) {
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  $('theme').value = t;
}
try { setTheme(localStorage.getItem('theme') || ''); } catch { /* storage blocked: follow the system */ }
$('theme').addEventListener('change', e => {
  setTheme(e.target.value);
  try { localStorage.setItem('theme', e.target.value); } catch { /* not remembered */ }
});
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', e => {
  if (e.target.files[0]) openFile(e.target.files[0]);
  e.target.value = ''; // so choosing the same file again still fires 'change'
});
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && (e.target.type === 'text' || e.target.type === 'search'))) return;
  if (e.key === 'Escape' && viewMode !== 'diff' && graphPath.length && graphRedraw && $('graph')) { graphPath.pop(); graphRedraw(); }
  if (e.key === 'ArrowDown' || e.key === 'j') { step(1); e.preventDefault(); }
  if (e.key === 'ArrowUp' || e.key === 'k') { step(-1); e.preventDefault(); }
});
document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', e => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  if (e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]);
});
