import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { project, run, hook, write, BIN } from './helpers.js';

const SRC = path.resolve(path.dirname(BIN), '../src');

test('agents cannot edit or delete the rulebook', () => {
  const p = project();
  assert.equal(hook(p, 'pre', { tool_name: 'Write', tool_input: { file_path: `${p}/.bbmemory/rules.json`, content: '{}' } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Edit', tool_input: { file_path: `${p}/.bbmemory/rules.json`, old_string: 'a', new_string: 'b' } }).code, 2);
  for (const c of ['rm -rf .bbmemory', 'echo {} > .bbmemory/rules.json', 'mv .bbmemory /tmp/x', "sed -i '' s/a/b/ .bbmemory/rules.json", "python3 -c 'open(\".bbmemory/rules.json\",\"w\")'", 'bbmemory remove no-push-main', 'npx bbmemory disable x']) {
    assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: c } }).code, 2, c);
  }
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'cat .bbmemory/rules.json' } }).code, 0, 'reading is fine');
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'bbmemory add --json {}' } }).code, 0, 'adding is fine');
});

test('agents cannot unhook BBmemory from Claude Code settings', () => {
  const p = project();
  run(p, ['init', '--claude']);
  const settings = `${p}/.claude/settings.json`;
  assert.match(fs.readFileSync(settings, 'utf8'), /bbmemory/);
  assert.equal(hook(p, 'pre', { tool_name: 'Write', tool_input: { file_path: settings, content: '{"hooks":{}}' } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Write', tool_input: { file_path: settings, content: fs.readFileSync(settings, 'utf8') + ' ' } }).code, 2, 'settings are human-only while BBmemory is on');
});

test('verify never reads outside the project, even through a symlink', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bbm-secret-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'PASSWORD=hunter2\n');
  const p = project();
  fs.symlinkSync(outside, path.join(p, 'linked'));
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(p, 'secret-link.txt'));
  run(p, ['add', '--json', JSON.stringify({ id: 'no-pw', primitive: 'banned_text', params: { pattern: 'PASSWORD' }, message: 'x' })]);
  run(p, ['add', '--json', JSON.stringify({ id: 'escape', primitive: 'required_file', params: { path: '../' + path.basename(outside) + '/secret.txt' }, message: 'x' })]);
  const rep = JSON.parse(run(p, ['verify', '--json']).out);
  assert.ok(!JSON.stringify(rep).includes('hunter2'), 'secret content never appears');
  assert.ok(!rep.failures.some(f => f.id === 'no-pw'), 'symlinked files are not scanned');
  assert.ok(rep.failures.some(f => f.id === 'escape' && f.detail === 'file is missing'), 'paths outside the project are treated as missing');
});

test('the private log stores no commands, paths or contents', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'lim', primitive: 'limit_count', params: { pattern: 'deploy', max: 5, window_hours: 1 }, message: 'x' })]);
  hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'deploy --token=SECRET123' } });
  hook(p, 'pre', { tool_name: 'Write', tool_input: { file_path: `${p}/private/notes.txt`, content: 'my diary' } });
  const log = fs.readFileSync(`${p}/.bbmemory/log.jsonl`, 'utf8');
  for (const s of ['SECRET123', 'deploy', 'notes.txt', 'my diary', 'private']) assert.ok(!log.includes(s), s);
});

test('starter pack blocks reading .env and key files', () => {
  const p = project();
  run(p, ['init', '--secrets']);
  write(p, '.env', 'API_KEY=x');
  assert.equal(hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/.env` } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/config/.env.local` } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/deploy/server.pem` } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/src/env.js` } }).code, 0);
});

test('the code has no network access and never runs rule text as code', () => {
  const code = fs.readdirSync(SRC).map(f => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n') + fs.readFileSync(BIN, 'utf8');
  for (const bad of ["'node:http'", "'node:https'", "'node:net'", "'node:dgram'", 'fetch(', 'eval(', 'new Function', 'execSync(', 'shell: true']) {
    assert.ok(!code.includes(bad), `found ${bad}`);
  }
});

test('huge or binary files are skipped, not loaded', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'no-x', primitive: 'banned_text', params: { pattern: 'XYZ' }, message: 'x' })]);
  write(p, 'big.txt', 'XYZ\n'.repeat(400_000));
  fs.writeFileSync(path.join(p, 'bin.dat'), Buffer.from([0, 88, 89, 90]));
  const rep = JSON.parse(run(p, ['verify', '--json']).out);
  assert.equal(rep.failures.length, 0);
});

test('a broken hook payload never crashes or blocks the agent', () => {
  const p = project();
  assert.equal(run(p, ['hook', 'pre'], 'not json').code, 0);
});
