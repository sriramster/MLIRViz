'use strict';
/* global opName, netBraces */

// Op graph of one function or region body, read from the IR text (any form, no dialect knowledge):
// each op is a node, an edge goes from the op that defines a %value to each op that uses it, and nesting comes
// from braces. An op with regions is one node; the outer values its body uses count as its inputs.

const G_RESULTS = /^\s*(%[\w$.-]+(?::\d+)?(?:\s*,\s*%[\w$.-]+(?::\d+)?)*)\s+=\s/; // "%0 = ", "%0:2 = ", "%a, %b = "
const G_NAME = /%[\w$.-]+/g; // %0, %arg0, %cst_3 (the #1 of %0#1 is not part of the name)
const gEnc = new TextEncoder(), gBuf = new Uint8Array(3 * 4096);

/** Names on an op's first line: results, values it defines for its regions ("%arg0: i32", "%i = ..."), and uses. */
function headerNames(line) {
  const res = G_RESULTS.exec(line), results = res ? res[1].match(G_NAME) : [], args = [], uses = [];
  const from = res ? res[0].length : 0;
  for (const m of line.slice(from).matchAll(G_NAME)) {
    const rest = line.slice(from + m.index + m[0].length);
    if (/^:\s/.test(rest) || /^\s=\s/.test(rest)) args.push(m[0]);
    else if (!uses.includes(m[0])) uses.push(m[0]);
  }
  return { results, args, uses };
}

/**
 * Ops of a snapshot text, in order: [{ id, op, start, end, line, results, args, uses, parent, children, name }].
 * start/end: first and last line (0-based); args: values defined for its regions (function and block arguments);
 * children: ids of the ops directly inside its regions; name: first @symbol on its line, if any.
 */
function parseOps(text) {
  const ops = [], open = []; // open: ops whose regions are not closed yet, with the brace depth they started at
  let depth = 0;
  text.split('\n').forEach((line, i) => {
    const top = open.length ? ops[open[open.length - 1].id] : null, net = netBraces(line);
    if (/^\s*\^/.test(line)) { // block header: its arguments belong to the enclosing op
      if (top) for (const m of line.matchAll(/(%[\w$.-]+):\s/g)) top.args.push(m[1]);
    } else {
      const op = opName(gBuf, gEnc.encodeInto(line.slice(0, 4096), gBuf).written);
      if (op) {
        const id = ops.length, h = headerNames(line);
        ops.push({ id, op, start: i, end: i, line, ...h, parent: top ? top.id : null, children: [], name: (line.match(/@[\w$.-]+/) || [null])[0] });
        if (top) top.children.push(id);
        if (net > 0) open.push({ id, depth });
      } else if (net < 0) {
        while (open.length && depth + net <= open[open.length - 1].depth) ops[open.pop().id].end = i;
      }
    }
    depth += net;
  });
  return ops;
}

/**
 * Graph of the ops directly inside op `scope`: { nodes, edges }. nodes: inputs first ({ kind: 'input', label, arg }:
 * a value used inside but defined outside; arg = it is an argument of the scope op), then ({ kind: 'op', op }) per op.
 * edges: [from, to] node indices.
 */
function graphFor(ops, scope) {
  const innerMemo = new Map(), extMemo = new Map();
  const inner = id => { // values defined inside op `id`: its region arguments, and everything its body ops define
    if (innerMemo.has(id)) return innerMemo.get(id);
    const s = new Set(ops[id].args);
    for (const c of ops[id].children) { for (const r of ops[c].results) s.add(r); for (const v of inner(c)) s.add(v); }
    innerMemo.set(id, s);
    return s;
  };
  const ext = id => { // values op `id` uses from outside itself, its body included
    if (extMemo.has(id)) return extMemo.get(id);
    const inn = inner(id), seen = new Set(), out = [];
    const add = v => { if (!inn.has(v) && !seen.has(v)) { seen.add(v); out.push(v); } };
    ops[id].uses.forEach(add);
    for (const c of ops[id].children) ext(c).forEach(add);
    extMemo.set(id, out);
    return out;
  };
  const kids = ops[scope].children, defined = new Set(kids.flatMap(c => ops[c].results));
  const inputs = [];
  for (const c of kids) for (const v of ext(c)) if (!defined.has(v) && !inputs.includes(v)) inputs.push(v);
  const nodes = [...inputs.map(v => ({ kind: 'input', label: v, arg: ops[scope].args.includes(v) })), ...kids.map(c => ({ kind: 'op', op: ops[c] }))];
  const by = new Map(inputs.map((v, i) => [v, i]));
  kids.forEach((c, k) => { for (const r of ops[c].results) by.set(r, inputs.length + k); });
  const edges = [], seen = new Set();
  kids.forEach((c, k) => {
    const t = inputs.length + k;
    for (const v of ext(c)) {
      const s = by.get(v), key = `${s},${t}`;
      if (s === undefined || s === t || seen.has(key)) continue;
      seen.add(key); edges.push([s, t]);
    }
  });
  return { nodes, edges };
}

/**
 * Layered layout: { rank, x } per node. rank: longest path from the inputs; x: position within its rank, centred on 0,
 * ordered by a few barycenter sweeps to cut crossings. Nodes not fed by any of `anchors` (e.g. the function's
 * arguments) - constants, empty tensors, weight preparation - sit as late as possible, just above their first consumer,
 * instead of piling up at the top. Without anchors, only nodes with no inputs move.
 * Nodes are expected in text order, so edges point forward; a backward edge (graph regions) is ignored for ranking.
 */
function layoutGraph(n, edges, anchors = []) {
  const preds = Array.from({ length: n }, () => []), succs = Array.from({ length: n }, () => []);
  for (const [s, t] of edges) { succs[s].push(t); preds[t].push(s); }
  const rank = new Array(n).fill(0);
  for (let t = 0; t < n; t++) for (const s of preds[t]) if (s < t) rank[t] = Math.max(rank[t], rank[s] + 1);
  const fed = new Uint8Array(n); // reachable from an anchor
  for (const a of anchors) fed[a] = 1;
  for (let t = 0; t < n; t++) if (!fed[t] && preds[t].some(s => s < t && fed[s])) fed[t] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const late = anchors.length ? !fed[i] : !preds[i].length;
    const next = succs[i].filter(t => t > i);
    if (late && next.length) rank[i] = Math.max(0, Math.min(...next.map(t => rank[t])) - 1);
  }
  const layers = [];
  for (let i = 0; i < n; i++) (layers[rank[i]] ||= []).push(i);
  const x = new Array(n).fill(0);
  const place = layer => layer.forEach((v, k) => { x[v] = k - (layer.length - 1) / 2; });
  layers.forEach(l => l && place(l));
  const avg = (v, nb) => (nb[v].length ? nb[v].reduce((t, u) => t + x[u], 0) / nb[v].length : x[v]);
  for (let it = 0; it < 4; it++) {
    for (let r = 1; r < layers.length; r++) if (layers[r]) { const k = new Map(layers[r].map(v => [v, avg(v, preds)])); layers[r].sort((a, b) => k.get(a) - k.get(b)); place(layers[r]); }
    for (let r = layers.length - 2; r >= 0; r--) if (layers[r]) { const k = new Map(layers[r].map(v => [v, avg(v, succs)])); layers[r].sort((a, b) => k.get(a) - k.get(b)); place(layers[r]); }
  }
  return { rank, x };
}

/**
 * The part of graph `g` made of the node indices in `shown`: { idx (shown nodes in text order), edges (between shown
 * nodes, as positions in idx), hiddenIn / hiddenOut (per position: edges from / to nodes not shown) }.
 */
function subgraph(g, shown) {
  const idx = [...shown].sort((a, b) => a - b), at = new Map(idx.map((v, k) => [v, k]));
  const edges = [], hiddenIn = new Array(idx.length).fill(0), hiddenOut = new Array(idx.length).fill(0);
  for (const [s, t] of g.edges) {
    const a = at.get(s), b = at.get(t);
    if (a !== undefined && b !== undefined) edges.push([a, b]);
    else if (b !== undefined) hiddenIn[b]++;
    else if (a !== undefined) hiddenOut[a]++;
  }
  return { idx, edges, hiddenIn, hiddenOut };
}

/** Node indices directly connected to node k: side 'in' (its inputs), 'out' (its users) or 'both'. */
function neighbours(g, k, side = 'both') {
  const out = [];
  for (const [s, t] of g.edges) {
    if (t === k && side !== 'out') out.push(s);
    if (s === k && side !== 'in') out.push(t);
  }
  return out;
}

/**
 * Pairs the nodes of two graphs of the same scope, before (gA) and after (gB) a pass. lineAB: line of `before` ->
 * line of `after` for lines the diff kept. Two op nodes match if their first lines are paired; two input nodes match
 * if they have the same name. Returns { ab, ba }: node index maps.
 */
function matchNodes(gA, gB, lineAB) {
  const byStart = new Map(), byLabel = new Map(), ab = new Map(), ba = new Map();
  gB.nodes.forEach((n, k) => { if (n.kind === 'op') byStart.set(n.op.start, k); else byLabel.set(n.label, k); });
  gA.nodes.forEach((n, k) => {
    const t = n.kind === 'op' ? (lineAB.has(n.op.start) ? byStart.get(lineAB.get(n.op.start)) : undefined) : byLabel.get(n.label);
    if (t !== undefined) { ab.set(k, t); ba.set(t, k); }
  });
  return { ab, ba };
}

const LOC_LINK_CAP = 8; // a location part on more ops than this (per side) is too common to link by

/**
 * Links ops by source location where matchNodes found no twin (the pass changed their line). An unpaired op on one
 * side is linked to the unpaired ops on the other side whose location shares a part with it; if there are none, to
 * the paired ones (fusion: the removed op -> the op it was fused into, which kept its line). Many-to-many, kept
 * symmetric. leavesA / leavesB: node index -> its location parts (locLeaves). Parts on more than LOC_LINK_CAP ops of
 * a side are skipped. Returns { ab, ba }: node index -> array of linked node indices.
 */
function locLinks(gA, gB, twins, leavesA, leavesB) {
  const index = (g, leaves) => { // location part -> op nodes with it
    const m = new Map();
    g.nodes.forEach((n, k) => {
      if (n.kind !== 'op') return;
      for (const l of leaves(k)) { if (!m.has(l)) m.set(l, []); m.get(l).push(k); }
    });
    return m;
  };
  const inA = index(gA, leavesA), inB = index(gB, leavesB), ab = new Map(), ba = new Map();
  const link = (m, x, y) => { if (!m.has(x)) m.set(x, []); if (!m.get(x).includes(y)) m.get(x).push(y); };
  const from = (g, leaves, paired, mine, theirs, otherPaired, add) => g.nodes.forEach((n, k) => {
    if (n.kind !== 'op' || paired.has(k)) return;
    const cands = new Set();
    for (const l of leaves(k)) {
      const o = theirs.get(l);
      if (o && o.length <= LOC_LINK_CAP && mine.get(l).length <= LOC_LINK_CAP) o.forEach(v => cands.add(v));
    }
    const free = [...cands].filter(v => !otherPaired.has(v));
    (free.length ? free : [...cands]).forEach(v => add(k, v));
  });
  from(gA, leavesA, twins.ab, inA, inB, twins.ba, (x, y) => { link(ab, x, y); link(ba, y, x); });
  from(gB, leavesB, twins.ba, inB, inA, twins.ab, (y, x) => { link(ab, x, y); link(ba, y, x); });
  return { ab, ba };
}

if (typeof module !== 'undefined') module.exports = { parseOps, graphFor, layoutGraph, subgraph, neighbours, matchNodes, locLinks };
