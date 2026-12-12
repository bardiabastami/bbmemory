// Safety helpers: time-boxed regex, real-path checks, shell-command splitting.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const REGEX_TIMEOUT_MS = 250;
const MAX_INPUT = 200_000;

// Regexes from rulebooks run inside a sandboxed context with a hard time limit,
// so a malicious or badly written pattern can never hang the agent.
const ctx = vm.createContext(Object.create(null));
vm.runInContext(`
  globalThis.__test = (p, f, s) => new RegExp(p, f).test(s);
  globalThis.__lines = (p, f, s) => {
    const rx = new RegExp(p, f), out = [], lines = s.split('\\n');
    for (let i = 0; i < lines.length && out.length < 200; i++) if (rx.test(lines[i])) out.push(i + 1);
    return out.join(',');
  };
`, ctx);

function run(fn, p, f, s) {
  ctx.__a = [String(p), String(f || '').replace('g', ''), String(s).slice(0, MAX_INPUT)];
  try {
    return vm.runInContext(`${fn}(__a[0], __a[1], __a[2])`, ctx, { timeout: REGEX_TIMEOUT_MS });
  } catch (e) {
    if (/timed out/i.test(String(e?.message))) throw new Error(`pattern took longer than ${REGEX_TIMEOUT_MS}ms and was stopped; simplify it`);
    throw e;
  }
}

export const rxTest = (pattern, flags, s) => run('__test', pattern, flags, s);
export const rxLines = (pattern, flags, s) => { const r = run('__lines', pattern, flags, s); return r ? r.split(',').map(Number) : []; };

// macOS and Windows file systems ignore letter case by default, so path rules must too.
export const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';
export const fold = s => (CASE_INSENSITIVE_FS ? s.toLowerCase() : s);

// Real path of p even if it doesn't exist yet: resolve the nearest existing parent, keep the rest.
export function realNearest(p) {
  let cur = path.resolve(p);
  const rest = [];
  while (true) {
    try { return path.join(fs.realpathSync(cur), ...rest); } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    rest.unshift(path.basename(cur));
    cur = parent;
  }
}

// Project-relative POSIX paths for p: as written and after resolving symlinks. null parts are outside.
export function relForms(root, p) {
  const realRoot = fs.realpathSync(root);
  const forms = new Set();
  for (const abs of [path.resolve(root, p), realNearest(path.resolve(root, p))]) {
    for (const base of [root, realRoot]) {
      const rel = path.relative(base, abs);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) forms.add(rel.split(path.sep).join('/'));
    }
  }
  return [...forms];
}

// Split a shell command into simple segments (on && || ; | and newlines), quotes removed.
export function segments(cmd) {
  return String(cmd).split(/&&|\|\||;|\||\n/).map(s => s.replace(/["'\\]/g, '').trim()).filter(Boolean);
}

export function unquote(cmd) {
  return String(cmd).replace(/["'\\]/g, '');
}
