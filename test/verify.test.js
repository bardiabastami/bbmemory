import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { project, run, hook, write } from './helpers.js';

test('verify finds banned text with file and line, and the Stop hook sends the agent back', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'no-console', primitive: 'banned_text', params: { pattern: 'console\\.log', files: 'src/**' }, message: 'Remove debug logging.' })]);
  write(p, 'src/app.js', 'const a = 1;\nconsole.log(a);\n');
  const v = run(p, ['verify']);
  assert.equal(v.code, 1);
  assert.match(v.out, /src\/app\.js:2/);
  const stop = hook(p, 'stop', {});
  assert.equal(stop.code, 2);
  assert.match(stop.err, /Remove debug logging/);
  write(p, 'src/app.js', 'const a = 1;\n');
  assert.equal(hook(p, 'stop', {}).code, 0);
});

test('Stop hook gives up after 3 tries so an agent never loops forever', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'need-readme', primitive: 'required_file', params: { path: 'README.md' }, message: 'Add a README.md.' })]);
  const codes = [false, true, true, true].map(active => hook(p, 'stop', { stop_hook_active: active }).code);
  assert.deepEqual(codes, [2, 2, 2, 0]);
  assert.equal(hook(p, 'stop', { stop_hook_active: false }).code, 2, 'a new turn starts counting again');
});

test('max_lines, required_text and valid_json', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'short', primitive: 'max_lines', params: { max: 3, files: '**/*.js' }, message: 'Split long files.' })]);
  run(p, ['add', '--json', JSON.stringify({ id: 'licence', primitive: 'required_text', params: { pattern: 'SPDX-License', files: 'src/**' }, message: 'Add the licence header.' })]);
  run(p, ['add', '--json', JSON.stringify({ id: 'json-ok', primitive: 'valid_json', params: { files: '**/*.json' }, message: 'Fix the JSON.' })]);
  write(p, 'src/long.js', '1\n2\n3\n4\n5\n');
  write(p, 'data.json', '{bad');
  const rep = JSON.parse(run(p, ['verify', '--json']).out);
  assert.deepEqual(rep.failures.map(f => f.id).sort(), ['json-ok', 'licence', 'short']);
});

test('in a git project only changed files are checked', () => {
  const p = project({ git: true });
  run(p, ['add', '--json', JSON.stringify({ id: 'no-todo', primitive: 'banned_text', params: { pattern: 'TODO' }, message: 'Finish the TODO.' })]);
  write(p, 'old.js', '// TODO old\n');
  const { execFileSync } = require_();
  execFileSync('git', ['-C', p, 'add', '.']);
  execFileSync('git', ['-C', p, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
  write(p, 'new.js', 'ok\n');
  const rep = JSON.parse(run(p, ['verify', '--json']).out);
  assert.equal(rep.scope, 'changed files');
  assert.equal(rep.pass, true);
  assert.equal(JSON.parse(run(p, ['verify', '--all', '--json']).out).pass, false);
});

import * as cp from 'node:child_process';
function require_() { return cp; }

test('import finds rule-like lines in AGENTS.md / CLAUDE.md', () => {
  const p = project();
  write(p, 'CLAUDE.md', '# Notes\n- Never push to main.\n- Always run npm test before you commit.\n- The logo is blue.\n');
  const found = JSON.parse(run(p, ['import', '--json']).out);
  const texts = found.map(f => f.text);
  assert.ok(texts.includes('Never push to main.'));
  assert.ok(texts.includes('Always run npm test before you commit.'));
  assert.ok(!texts.some(t => t.includes('logo is blue')));
  assert.ok(!texts.some(t => t.includes('bbmemory')), 'its own instruction block is skipped');
});
