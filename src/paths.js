// Path safety: BBmemory only ever reads inside the project that owns a .bbmemory folder.
import fs from 'node:fs';
import path from 'node:path';

export const DIR = '.bbmemory';
export const MAX_FILE_BYTES = 1_000_000;
export const IGNORED_DIRS = new Set(['.git', 'node_modules', DIR, 'dist', 'build', '.next', '.venv', 'venv', '__pycache__']);

// Walk up from `start` to find the project root (the folder holding .bbmemory).
// Stops at the user's home folder and never goes above it.
export function findRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  const home = path.resolve(process.env.HOME || '/');
  while (true) {
    if (fs.existsSync(path.join(dir, DIR, 'rules.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir || dir === home) return null;
    dir = parent;
  }
}

// Resolve `p` against root and return its real path only if it stays inside root.
// Symlinks that point outside the project are refused.
export function safeResolve(root, p) {
  const realRoot = fs.realpathSync(root);
  const abs = path.resolve(realRoot, p);
  let real;
  try { real = fs.realpathSync(abs); } catch { real = abs; }
  const rel = path.relative(realRoot, real);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return real;
  return null;
}

export function isInside(root, p) {
  return safeResolve(root, p) !== null;
}

// Minimal glob: ** = any folders, * = anything but '/', ? = one char. Matches project-relative paths.
// Globs ignore letter case everywhere: safer for secrets (.ENV), and macOS/Windows file systems ignore case anyway.
export function globToRegex(glob, flags = 'i') {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', flags);
}

export function matchGlob(glob, relPath) {
  const p = relPath.split(path.sep).join('/');
  const globs = Array.isArray(glob) ? glob : [glob];
  return globs.some(g => globToRegex(g).test(p) || (!g.includes('/') && globToRegex(g).test(path.posix.basename(p))));
}

// Read a text file safely: inside root, not too big, not binary.
export function readText(root, rel) {
  const real = safeResolve(root, rel);
  if (!real) return null;
  let st;
  try { st = fs.statSync(real); } catch { return null; }
  if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
  const buf = fs.readFileSync(real);
  if (buf.includes(0)) return null; // binary
  return buf.toString('utf8');
}

// List project files (relative paths), skipping ignored folders and anything outside root.
export function listFiles(root, limit = 20000) {
  const out = [];
  const realRoot = fs.realpathSync(root);
  const walk = dir => {
    if (out.length >= limit) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= limit) return;
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue; // never follow links
      if (e.isDirectory()) { if (!IGNORED_DIRS.has(e.name)) walk(abs); }
      else if (e.isFile()) out.push(path.relative(realRoot, abs));
    }
  };
  walk(realRoot);
  return out;
}
