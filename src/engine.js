// The engine: checks actions before they run, verifies outputs before "done", keeps a private local log.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DIR, listFiles, isInside } from './paths.js';
import { PRIMITIVES, WRITE_TOOLS, toolPath } from './primitives.js';
import { loadBook } from './rules.js';

const logPath = root => path.join(root, DIR, 'log.jsonl');
const statePath = root => path.join(root, DIR, 'state.json');
export const MAX_STOP_RETRIES = 3;

// History holds only tool names, times and rule tags - never commands, file contents or paths.
export function readHistory(root, max = 5000) {
  const p = logPath(root);
  if (!fs.existsSync(p)) return [];
  const lines = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).slice(-max);
  return lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function appendHistory(root, event) {
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  fs.appendFileSync(logPath(root), JSON.stringify(event) + '\n');
}

// Built-in guard: an agent may ADD rules, but may not delete or weaken them, or unhook BBmemory.
// Humans change rules from their own terminal, outside the agent.
export function tamperCheck(root, tool, input = {}) {
  if (WRITE_TOOLS.includes(tool)) {
    const p = toolPath(input);
    if (p) {
      const rel = path.relative(root, path.resolve(root, p)).split(path.sep).join('/');
      if (rel === DIR || rel.startsWith(DIR + '/')) return 'Agents cannot edit .bbmemory/ directly. Use `bbmemory add` to add a rule; only a human can remove one.';
      if (/^\.claude\/settings(\.local)?\.json$/.test(rel)) {
        const before = input.old_string ?? (fs.existsSync(path.resolve(root, p)) ? fs.readFileSync(path.resolve(root, p), 'utf8') : '');
        const after = input.new_string ?? input.content ?? '';
        if (/bbmemory/.test(before) && !/bbmemory/.test(after)) return 'This edit would remove the BBmemory hooks. Only a human can do that.';
      }
    }
  }
  if (tool === 'Bash' && typeof input.command === 'string') {
    const c = input.command;
    if (/bbmemory(\.js)?\s+(remove|disable|reset)\b/.test(c)) return 'Only a human can remove or disable BBmemory rules (run it in your own terminal).';
    if (/\.bbmemory/.test(c) && /(\brm\b|\bmv\b|\bcp\b|>|\btee\b|\bsed\b[^|;]*-i|\btruncate\b|\bchmod\b|\bln\b|\bpython3?\b|\bnode\s+-e|\bperl\b|\bdd\b)/.test(c)) {
      return 'Agents cannot change .bbmemory/ with shell commands. Use `bbmemory add`.';
    }
  }
  return null;
}

// PreToolUse: returns { allowed, violations[] }. Logs the event (tags only) when allowed.
export function checkAction(root, tool, input = {}, now = Date.now()) {
  const tamper = tamperCheck(root, tool, input);
  if (tamper) return { allowed: false, violations: [{ id: 'bbmemory.tamper-guard', message: tamper, severity: 'error' }] };

  const book = loadBook(root);
  const history = readHistory(root);
  const ctx = { tool, input, root, history, now };
  const violations = [];
  const tags = [];
  if (WRITE_TOOLS.includes(tool)) tags.push('edit');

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
  // Built-in gate: outputs are checked before every commit, so bad work can't be committed mid-task.
  if (tool === 'Bash' && typeof input.command === 'string' && /\bgit\b[^|;&]*\bcommit\b/.test(input.command)
      && !violations.some(v => v.severity === 'error') && book.rules.some(r => r.enabled && r.kind === 'output')) {
    const rep = verify(root);
    if (!rep.pass) violations.push({ id: 'bbmemory.verify-before-commit', message: 'Fix these before committing:\n' + formatReport(rep), severity: 'error' });
  }
  const allowed = !violations.some(v => v.severity === 'error');
  if (allowed) appendHistory(root, { t: new Date(now).toISOString(), tool, tags });
  return { allowed, violations };
}

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

export function headCommit(root) {
  try { return git(root, ['rev-parse', 'HEAD']).trim(); } catch { return null; }
}

// Which files to verify: files changed since `base` (the commit the session started on) plus
// uncommitted files, if the project uses git. Otherwise every file.
export function changedFiles(root, base = null) {
  try {
    const out = git(root, ['status', '--porcelain', '-uall']);
    const files = new Set(out.split('\n').filter(Boolean).map(l => l.slice(3).split(' -> ').pop().replace(/^"|"$/g, '')));
    if (base && /^[0-9a-f]{7,64}$/.test(base)) {
      try { git(root, ['diff', '--name-only', base, 'HEAD']).split('\n').filter(Boolean).forEach(f => files.add(f)); } catch {}
    }
    return [...files].filter(f => !f.startsWith(DIR + '/') && isInside(root, f) && fs.existsSync(path.join(root, f)));
  } catch {
    return null; // not a git repo
  }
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
  fs.writeFileSync(path.join(root, DIR, 'last-verify.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

function readState(root) {
  try { return JSON.parse(fs.readFileSync(statePath(root), 'utf8')); } catch { return {}; }
}
function writeState(root, state) {
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  fs.writeFileSync(statePath(root), JSON.stringify(state, null, 2) + '\n');
}

// Remember the commit a session started on, so "done" checks cover work it already committed.
export function sessionBase(root, session) {
  const state = readState(root);
  state.bases = state.bases || {};
  if (!state.bases[session]) {
    state.bases[session] = headCommit(root) || 'none';
    const ids = Object.keys(state.bases);
    if (ids.length > 50) delete state.bases[ids[0]];
    writeState(root, state);
  }
  return state.bases[session] === 'none' ? null : state.bases[session];
}

// Stop-hook memory: how many times in a row this session was sent back to fix things.
export function bumpStopAttempts(root, session, reset = false) {
  const state = readState(root);
  state.sessions = state.sessions || {};
  const n = reset ? 0 : (state.sessions[session] || 0) + 1;
  state.sessions[session] = n;
  writeState(root, state);
  return n;
}

// Text written for an AI agent: short, exact, with the fix.
export function formatViolations(vs) {
  return vs.map(v => `BBmemory blocked this (${v.id}): ${v.message}${v.detail ? ` [${v.detail}]` : ''}`).join('\n');
}

export function formatReport(rep) {
  if (rep.pass && rep.failures.length === 0) return `BBmemory: all ${rep.rules_checked.length} checks passed on ${rep.files} ${rep.scope}.`;
  const lines = rep.failures.map((f, i) => `${i + 1}. [${f.id}] ${f.file ? f.file + (f.line ? ':' + f.line : '') + ' - ' : ''}${f.detail || ''}\n   Fix: ${f.message}`);
  const head = rep.pass ? 'BBmemory: passed with warnings:' : `BBmemory: ${rep.failures.filter(f => f.severity === 'error').length} problem(s) to fix before you finish:`;
  return [head, ...lines].join('\n');
}
