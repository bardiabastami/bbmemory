import { test } from 'node:test';
import assert from 'node:assert/strict';
import { project, run, hook } from './helpers.js';

test('deny_command blocks a matching command and lets others through', () => {
  const p = project();
  assert.equal(run(p, ['add', '--json', JSON.stringify({ id: 'no-push-main', primitive: 'deny_command', params: { pattern: 'git push.*\\bmain\\b' }, message: 'Push a branch instead.' })]).code, 0);
  const blocked = hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'git push origin main' } });
  assert.equal(blocked.code, 2);
  assert.match(blocked.err, /no-push-main.*Push a branch instead/);
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'git push origin feature-x' } }).code, 0);
});

test('deny_path blocks edits to protected files', () => {
  const p = project();
  run(p, ['add', 'no-migrations', '--primitive', 'deny_path', '--param', 'glob=migrations/**', '--message', 'Never edit old migrations; add a new one.']);
  assert.equal(hook(p, 'pre', { tool_name: 'Edit', tool_input: { file_path: `${p}/migrations/001.sql` } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Edit', tool_input: { file_path: `${p}/src/app.js` } }).code, 0);
});

test('require_prior: tests must run after the last edit before a commit', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'test-before-commit', primitive: 'require_prior', params: { trigger: 'git commit', required: 'npm (run )?test' }, message: 'Run npm test before committing.' })]);
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'npm test' } }).code, 0);
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }).code, 0);
  hook(p, 'pre', { tool_name: 'Edit', tool_input: { file_path: `${p}/a.js` } });
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'git commit -m y' } }).code, 2, 'edit after tests means tests must run again');
});

test('limit_count allows N times in the window, then blocks', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'two-deploys', primitive: 'limit_count', params: { pattern: 'vercel deploy', max: 2, window_hours: 24 }, message: 'Max 2 deploys a day; batch your changes.' })]);
  const d = () => hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'vercel deploy --prod' } }).code;
  assert.deepEqual([d(), d(), d()], [0, 0, 2]);
});

test('bad rules are refused with a message an agent can act on', () => {
  const p = project();
  const r1 = run(p, ['add', '--json', JSON.stringify({ id: 'x1', primitive: 'nope', message: 'm' })]);
  assert.equal(r1.code, 1); assert.match(r1.err, /unknown primitive/);
  const r2 = run(p, ['add', '--json', JSON.stringify({ id: 'x2', primitive: 'deny_command', params: {}, message: 'm' })]);
  assert.match(r2.err, /needs param "pattern"/);
  const r3 = run(p, ['add', '--json', JSON.stringify({ id: 'x3', primitive: 'deny_command', params: { pattern: '(a+)+$' }, message: 'm' })]);
  assert.match(r3.err, /nested repeat/);
});

test('a project without .bbmemory is ignored by the hook', () => {
  const r = hook('/tmp', 'pre', { tool_name: 'Bash', tool_input: { command: 'git push origin main' } });
  assert.equal(r.code, 0);
});

test('limit_count counts correctly past thousands of events and the log stays small', async () => {
  const fs = await import('node:fs');
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'lim', primitive: 'limit_count', params: { pattern: 'deploy', max: 20000, window_hours: 24 }, message: 'm' })]);
  const now = new Date().toISOString(), old = new Date(Date.now() - 40 * 86400_000).toISOString();
  const lines = [];
  for (let i = 0; i < 30000; i++) lines.push(JSON.stringify({ t: old, tool: 'Bash', tags: ['lim:hit'] }));
  for (let i = 0; i < 20000; i++) lines.push(JSON.stringify({ t: now, tool: 'Bash', tags: ['lim:hit'] }));
  fs.writeFileSync(`${p}/.bbmemory/log.jsonl`, lines.join('\n') + '\n');
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'deploy' } }).code, 2, '20000 recent hits must block');
  hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/x` } }); // an allowed event triggers trimming
  assert.ok(fs.statSync(`${p}/.bbmemory/log.jsonl`).size < 2_000_000, 'old events trimmed');
  assert.equal(hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'deploy' } }).code, 2, 'still blocks after trimming');
});
