// The rulebook: .bbmemory/rules.json. Plain data only - rules can never run code.
import fs from 'node:fs';
import path from 'node:path';
import { DIR } from './paths.js';
import { PRIMITIVES } from './primitives.js';
import { rxTest } from './safety.js';

export const FORMAT = '0.1';
export const MAX_PATTERN = 500;

export function rulesPath(root) { return path.join(root, DIR, 'rules.json'); }

export function emptyBook() { return { bbmemory: FORMAT, rules: [] }; }

export function loadBook(root) {
  const p = rulesPath(root);
  if (!fs.existsSync(p)) return emptyBook();
  const book = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!book || !Array.isArray(book.rules)) throw new Error('rules.json is not a BBmemory rulebook');
  return book;
}

export function saveBook(root, book) {
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  fs.writeFileSync(rulesPath(root), JSON.stringify(book, null, 2) + '\n');
}

// Reject patterns that could hang the engine (catastrophic backtracking) or are too long.
export function safeRegex(pattern, flags = '') {
  if (typeof pattern !== 'string' || pattern.length === 0) throw new Error('pattern must be a non-empty string');
  if (pattern.length > MAX_PATTERN) throw new Error(`pattern longer than ${MAX_PATTERN} characters`);
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(pattern)) throw new Error('pattern has a nested repeat like (a+)+ which can hang; simplify it');
  if (!/^[gimsuy]*$/.test(flags)) throw new Error('bad regex flags');
  rxTest(pattern, flags, ''); // compiles it inside the sandbox; throws on bad syntax or a hang
  return true;
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

// Validate a rule and fill defaults. Throws with a message an agent can act on.
export function normalizeRule(input) {
  const r = { ...input };
  if (!ID_RE.test(r.id || '')) throw new Error('id must be 2-64 chars: lowercase letters, digits, . _ -');
  const prim = PRIMITIVES[r.primitive];
  if (!prim) throw new Error(`unknown primitive "${r.primitive}". Run: bbmemory primitives`);
  r.kind = prim.kind;
  r.params = r.params || {};
  for (const [name, spec] of Object.entries(prim.params)) {
    if (spec.required && r.params[name] === undefined) throw new Error(`primitive ${r.primitive} needs param "${name}": ${spec.doc}`);
  }
  for (const name of Object.keys(r.params)) {
    if (!prim.params[name]) throw new Error(`primitive ${r.primitive} has no param "${name}". Allowed: ${Object.keys(prim.params).join(', ')}`);
  }
  for (const [name, spec] of Object.entries(prim.params)) {
    if (spec.regex && r.params[name] !== undefined) safeRegex(r.params[name], r.params.flags || '');
  }
  if (r.primitive === 'limit_count') {
    const w = Number(r.params.window_hours), m = Number(r.params.max);
    if (!(w >= 1 && w <= 744)) throw new Error('window_hours must be between 1 and 744 (31 days)');
    if (!(Number.isInteger(m) && m >= 1 && m <= 50000)) throw new Error('max must be a whole number from 1 to 50000');
  }
  if (typeof r.message !== 'string' || !r.message.trim()) throw new Error('message is required: what the agent should do instead');
  r.severity = r.severity || 'error';
  if (!['error', 'warn'].includes(r.severity)) throw new Error('severity must be error or warn');
  r.enabled = r.enabled !== false;
  r.created = r.created || new Date().toISOString();
  if (r.source && typeof r.source !== 'object') r.source = { text: String(r.source) };
  return r;
}

// Agents may only ADD new rules. Changing an existing rule needs `replace` (humans only).
export function addRule(root, input, { replace = false } = {}) {
  const book = loadBook(root);
  const rule = normalizeRule(input);
  const i = book.rules.findIndex(x => x.id === rule.id);
  if (i >= 0 && !replace) throw new Error(`a rule "${rule.id}" already exists. Pick a new id; only a human can change an existing rule (bbmemory replace).`);
  if (!replace) rule.enabled = true; // a new rule from an agent always starts switched on
  if (i >= 0) book.rules[i] = rule; else book.rules.push(rule);
  saveBook(root, book);
  return rule;
}
