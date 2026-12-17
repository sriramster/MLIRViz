'use strict';

// Colour rules for the graph: one rule per line, "pattern colour". A pattern is an op name where * matches anything
// (linalg.generic, linalg.*, *.yield), or /regex/flags matched against the op's whole line. The colour is one of
// RULE_COLOURS; without one, a rule takes the first colour no earlier rule uses. The first matching rule wins.

const RULE_COLOURS = ['blue', 'orange', 'aqua', 'yellow', 'magenta', 'green', 'violet', 'red']; // dataviz categorical order

/**
 * Returns { rules: [{ text, pattern, colour, slot (index in RULE_COLOURS), test(op, line) }], errors: [message] }.
 * Blank lines and lines starting with # are skipped.
 */
function parseRules(text) {
  const rules = [], errors = [], used = new Set();
  const pending = []; // rules without a colour, given one after all explicit colours are known
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = /^(.*\S)\s+(\S+)$/.exec(line), named = m && RULE_COLOURS.includes(m[2].toLowerCase());
    const pattern = named ? m[1] : line;
    let test;
    const re = /^\/(.+)\/([a-z]*)$/.exec(pattern);
    try {
      if (re) {
        const r = new RegExp(re[1], re[2].replace(/[gy]/g, ''));
        test = (op, l) => r.test(l);
      } else if (/\s/.test(pattern)) {
        throw new Error(`"${m ? m[2] : ''}" is not a colour (${RULE_COLOURS.join(', ')})`);
      } else {
        const r = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
        test = op => r.test(op);
      }
    } catch (e) {
      errors.push(`line ${i + 1}: ${e.message}`);
      return;
    }
    const rule = { text: line, pattern, colour: named ? m[2].toLowerCase() : null, test };
    if (rule.colour) used.add(rule.colour); else pending.push(rule);
    rules.push(rule);
  });
  for (const r of pending) {
    r.colour = RULE_COLOURS.find(c => !used.has(c)) || RULE_COLOURS[(rules.indexOf(r)) % RULE_COLOURS.length];
    used.add(r.colour);
  }
  for (const r of rules) r.slot = RULE_COLOURS.indexOf(r.colour);
  return { rules, errors };
}

/** Index of the first rule matching an op (its name and line), or -1. */
function ruleFor(rules, op, line) {
  return rules.findIndex(r => r.test(op, line));
}

if (typeof module !== 'undefined') module.exports = { parseRules, ruleFor, RULE_COLOURS };
