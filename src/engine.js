// The engine: checks actions before they run, verifies outputs before commits and "done", keeps a private local log.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DIR, listFiles, isInside, globToRegex } from './paths.js';
import { PRIMITIVES, WRITE_TOOLS, toolPath } from './primitives.js';
import { loadBook } from './rules.js';
import { relForms, fold, segments, unquote } from './safety.js';

const logPath = root => path.join(root, DIR, 'log.jsonl');
const statePath = root => path.join(root, DIR, 'state.json');
export const MAX_STOP_RETRIES = 3;
export const LOG_KEEP_HOURS = 24 * 31;
const LOG_MAX_BYTES = 2_000_000;

// ---------- private history: tool names, times and rule tags only ----------
export function readHistory(root, max = 100_000) {
  const p = logPath(root);
  if (!fs.existsSync(p)) return [];
  const lines = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).slice(-max);
  // The same tool call can be logged twice if hooks are installed twice (plugin + settings): count it once.
  const seen = new Set();
  return lines.map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(e => e && !(e.id && (seen.has(e.id) || !seen.add(e.id))));
}

function appendHistory(root, event) {
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  const p = logPath(root);
  fs.appendFileSync(p, JSON.stringify(event) + '\n');
  try {
    if (fs.statSync(p).size > LOG_MAX_BYTES) {
      const since = Date.now() - LOG_KEEP_HOURS * 3600_000;
      const keep = readHistory(root).filter(e => Date.parse(e.t) >= since).slice(-50_000);
      fs.writeFileSync(p + '.tmp', keep.map(e => JSON.stringify(e)).join('\n') + '\n');
      fs.renameSync(p + '.tmp', p);
    }
  } catch {}
}

// ---------- tamper guard ----------
// Agents may ADD rules but not delete, weaken or unhook them. This is a guard against slips,
// not a sandbox: the Stop hook also DETECTS removed rules and tells the human.
const SETTINGS_RE = /(^|\/)\.claude\/settings(\.local)?\.json$/i;
const MUTATING = /(\brm\b|\bunlink\b|\bmv\b|\bcp\b|\brsync\b|>|\btee\b|\bsed\b|\bperl\b|\bpython\d*\b|\bnode\b|\bdeno\b|\bbun\b|\bruby\b|\btruncate\b|\bchmod\b|\bchflags\b|\bln\b|\bdd\b|\bfind\b|\bgit\s+(checkout|restore|stash|reset|clean|rm|mv|apply)\b|\bcd\b|\bpushd\b|\bjq\b|\bed\b|\bex\b|\bvi(m)?\b|\bnano\b|\bmkdir\b|\btouch\b)/;
// Does the command name .bbmemory, or a glob that could expand to it (.bb*, .b?memory, .*)?
function touchesDir(c) {
  for (const tok of c.split(/[\s=;|&<>(){}]+/)) {
    for (const comp of tok.split('/')) {
      const low = comp.toLowerCase();
      if (low.includes('bbmemory') && !/^bbmemory(\.js|@\S*)?$/.test(low)) return true; // e.g. *.bbmemory*, x.bbmemory
      if (!comp.startsWith('.')) continue;
      if (comp.toLowerCase() === DIR) return true;
      if (/[*?[]/.test(comp)) {
        try { if (globToRegex(comp.replace(/\[[^\]]*\]/g, '?'), 'i').test(DIR)) return true; } catch {}
      }
    }
  }
  return false;
}

function stripHarmless(c) {
  return c.replace(/\d?>&\d/g, ' ').replace(/\d?>\s*\/dev\/null/g, ' ');
}

export function tamperCheck(root, tool, input = {}) {
  if (WRITE_TOOLS.includes(tool)) {
    const p = toolPath(input);
    if (p) {
      for (const rel of relForms(root, p).concat([String(p).split(path.sep).join('/')])) {
        if (rel.toLowerCase().split('/').includes(DIR)) return 'Agents cannot write inside any .bbmemory/ folder. Use `bbmemory add` to add a rule; only a human can remove one.';
        if (/(^|\/)\.claude\/plugins\//i.test(rel)) return 'Agents cannot change installed Claude Code plugins while BBmemory is on. Ask the human.';
        if (SETTINGS_RE.test(rel)) return 'Agents cannot edit .claude/settings files while BBmemory is on (they control the hooks). Ask the human to make this change.';
      }
    }
  }
  if (tool === 'Bash' && typeof input.command === 'string') {
    const c = stripHarmless(unquote(input.command));
    if (/disableAllHooks/i.test(c)) return 'Agents cannot turn off hooks. Ask the human.';
    if (/\bclaude\b.*\bplugins?\s+(disable|uninstall|remove|autoremove|prune)\b/i.test(c) || /\bclaude\b.*\bplugins?\s+marketplace\s+remove\b/i.test(c)) {
      return 'Agents cannot disable or remove Claude Code plugins while BBmemory is on. Ask the human.';
    }
    if (/\.claude\/plugins/i.test(c) && MUTATING.test(c)) return 'Agents cannot change installed Claude Code plugins while BBmemory is on. Ask the human.';
    if (/bbmemory\S*\s+(remove|disable|replace|init|reset)\b/i.test(c) || /\$\{?\w+\}?\s+(remove|disable|replace)\b/.test(c)) {
      return 'Only a human can remove, disable or replace BBmemory rules, or re-run init (in their own terminal).';
    }
    if (/\.claude\/settings/i.test(c) && MUTATING.test(c)) return 'Agents cannot change .claude/settings files with shell commands while BBmemory is on.';
    if (touchesDir(c) && MUTATING.test(c) && !/^\s*bbmemory\S*\s+(add|rules|verify|primitives|import|test-action)\b/i.test(c)) {
      return 'Agents cannot change .bbmemory/ with shell commands. Use `bbmemory add`.';
    }
  }
  return null;
}

// A Bash command that probably changes files (counts as an "edit" for require_prior).
const BASH_EDIT = /(>|\btee\b|\bsed\s+-i|\bperl\s+-[a-z]*i|\bmv\b|\bcp\b|\brm\b|\bpatch\b|\btouch\b|\bgit\s+(apply|checkout|restore|merge|pull|stash|reset|rebase|cherry-pick)\b)/;
// "git ... commit" at the start of a command part (not git commit-tree, not log --grep=commit).
const COMMIT_RE = /^git\b(?:\s+(?:-[cC]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+commit(?:\s|$)/;
export const isCommit = cmd => segments(cmd).some(s => COMMIT_RE.test(s));

// PreToolUse: returns { allowed, violations[] }. Logs the event (tags only) when allowed, unless dry.
export function checkAction(root, tool, input = {}, { now = Date.now(), dry = false, eventId = null } = {}) {
  const tamper = tamperCheck(root, tool, input);
  if (tamper) return { allowed: false, violations: [{ id: 'bbmemory.tamper-guard', message: tamper, severity: 'error' }] };

  const book = loadBook(root);
  const history = readHistory(root);
  const ctx = { tool, input, root, history, now };
  const violations = [];
  const tags = [];
  if (WRITE_TOOLS.includes(tool)) tags.push('edit');
  if (tool === 'Bash' && typeof input.command === 'string' && BASH_EDIT.test(stripHarmless(input.command))) tags.push('edit');

  for (const r of book.rules.filter(r => r.enabled && r.kind === 'action')) {
    const prim = PRIMITIVES[r.primitive];
    if (!prim) continue;
    try {
      const hit = prim.check(r, ctx);
      if (hit) violations.push({ id: r.id, message: r.message, detail: hit.detail, severity: r.severity });
      if (prim.tags) tags.push(...prim.tags(r, ctx));
    } catch (e) {
      violations.push({ id: r.id, message: `rule could not run: ${e.message}`, severity: 'warn' });
    }
  }
  if (tool === 'Bash' && typeof input.command === 'string' && isCommit(input.command)
      && !violations.some(v => v.severity === 'error') && book.rules.some(r => r.enabled && r.kind === 'output')) {
    const rep = verify(root);
    if (!rep.pass) violations.push({ id: 'bbmemory.verify-before-commit', message: 'Fix these before committing:\n' + formatReport(rep), severity: 'error' });
  }
  const allowed = !violations.some(v => v.severity === 'error');
  const id = typeof eventId === 'string' && /^[\w-]{1,100}$/.test(eventId) ? eventId : undefined;
  if (allowed && !dry) appendHistory(root, { t: new Date(now).toISOString(), tool, tags, ...(id ? { id } : {}) });
  return { allowed, violations };
}

// ---------- which files changed ----------
// Git runs without a shell, with repo-config features that can run programs switched off.
const git = (root, args) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', root, ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

export function headCommit(root) {
  try { return git(root, ['rev-parse', 'HEAD']).trim(); } catch { return null; }
}

// Files changed since `base` plus uncommitted files, limited to this project folder (works in monorepos).
export function changedFiles(root, base = null) {
  let top;
  try { top = git(root, ['rev-parse', '--show-toplevel']).trim(); } catch { return null; }
  const realRoot = fs.realpathSync(root);
  const files = new Set();
  const toRoot = f => path.relative(realRoot, path.join(fs.realpathSync(top), f));
  try {
    const parts = git(root, ['status', '--porcelain=v1', '-z', '-uall', '--', '.']).split('\0');
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      files.add(toRoot(e.slice(3)));
      if (e[0] === 'R' || e[0] === 'C') i++; // skip the old name of a rename/copy
    }
    if (base && /^[0-9a-f]{7,64}$/.test(base)) {
      try { git(root, ['diff', '--name-only', '-z', base, 'HEAD', '--', '.']).split('\0').filter(Boolean).forEach(f => files.add(toRoot(f))); } catch {}
    }
  } catch { return null; }
  return [...files].filter(f => f && !f.startsWith('..') && !fold(f).split(path.sep).includes(fold(DIR))
    && isInside(root, f) && fs.existsSync(path.join(root, f)));
}

export function verify(root, { all = false, base = null } = {}) {
  const book = loadBook(root);
  let files = all ? null : changedFiles(root, base);
  const scope = files ? 'changed files' : 'all files';
  if (!files) files = listFiles(root);
  const failures = [];
  const checked = [];
  for (const r of book.rules.filter(r => r.enabled && r.kind === 'output')) {
    const prim = PRIMITIVES[r.primitive];
    if (!prim) continue;
    checked.push(r.id);
    try {
      for (const f of prim.verify(r, { root, files })) failures.push({ id: r.id, message: r.message, severity: r.severity, ...f });
    } catch (e) {
      failures.push({ id: r.id, message: `rule could not run: ${e.message}`, severity: 'warn' });
    }
  }
  const pass = !failures.some(f => f.severity === 'error');
  const report = { t: new Date().toISOString(), pass, scope, files: files.length, rules_checked: checked, failures };
  try { fs.writeFileSync(path.join(root, DIR, 'last-verify.json'), JSON.stringify(report, null, 2) + '\n'); } catch {}
  return report;
}

// ---------- session state ----------
function readState(root) {
  try { return JSON.parse(fs.readFileSync(statePath(root), 'utf8')); } catch { return {}; }
}
function writeState(root, state) {
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  fs.writeFileSync(statePath(root), JSON.stringify(state, null, 2) + '\n');
}

const activeRuleIds = root => loadBook(root).rules.filter(r => r.enabled).map(r => r.id);

// On a session's first action: remember its starting commit and which rules were on.
export function sessionStart(root, session) {
  const state = readState(root);
  state.bases = state.bases || {};
  if (!state.bases[session]) {
    state.bases[session] = { commit: headCommit(root) || null, rules: activeRuleIds(root), warned: false };
    const ids = Object.keys(state.bases);
    if (ids.length > 50) delete state.bases[ids[0]];
    writeState(root, state);
  }
  return state.bases[session];
}

// Rules that were on when the session started but are gone or switched off now.
export function removedRules(root, session) {
  const s = readState(root).bases?.[session];
  if (!s || !Array.isArray(s.rules)) return [];
  const now = new Set(activeRuleIds(root));
  return s.rules.filter(id => !now.has(id));
}

export function markRemovalWarned(root, session) {
  const state = readState(root);
  if (state.bases?.[session]) { state.bases[session].warned = true; writeState(root, state); }
  return true;
}

// How many times in a row this turn was sent back to fix things. A new turn starts at 0.
export function bumpStopAttempts(root, session, { reset = false, newTurn = false } = {}) {
  const state = readState(root);
  state.sessions = state.sessions || {};
  const prev = newTurn ? 0 : (state.sessions[session] || 0);
  const n = reset ? 0 : prev + 1;
  state.sessions[session] = n;
  writeState(root, state);
  return n;
}

// ---------- text written for an AI agent: short, exact, with the fix ----------
export function formatViolations(vs) {
  return vs.map(v => `BBmemory blocked this (${v.id}): ${v.message}${v.detail ? ` [${v.detail}]` : ''}`).join('\n');
}

export function formatReport(rep) {
  if (rep.pass && rep.failures.length === 0) return `BBmemory: all ${rep.rules_checked.length} checks passed on ${rep.files} ${rep.scope}.`;
  const lines = rep.failures.map((f, i) => `${i + 1}. [${f.id}] ${f.file ? f.file + (f.line ? ':' + f.line : '') + ' - ' : ''}${f.detail || ''}\n   Fix: ${f.message}`);
  const head = rep.pass ? 'BBmemory: passed with warnings:' : `BBmemory: ${rep.failures.filter(f => f.severity === 'error').length} problem(s) to fix before you finish:`;
  return [head, ...lines].join('\n');
}
