import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/bbmemory.js');

export function project({ git = false } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bbm-')));
  if (git) execFileSync('git', ['init', '-q', dir]);
  run(dir, ['init']);
  return dir;
}

export function run(cwd, args, input) {
  const r = spawnSync('node', [BIN, ...args], { cwd, input, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

export function hook(cwd, sub, payload) {
  return run(cwd, ['hook', sub], JSON.stringify({ cwd, session_id: 's1', ...payload }));
}

export function write(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}
