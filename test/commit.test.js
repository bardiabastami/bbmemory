import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { project, run, hook, write } from './helpers.js';

const g = (p, ...a) => execFileSync('git', ['-C', p, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a]);

function setup() {
  const p = project({ git: true });
  run(p, ['add', '--json', JSON.stringify({ id: 'no-console', primitive: 'banned_text', params: { pattern: 'console\\.log', files: 'src/**' }, message: 'Remove debug logging.' })]);
  write(p, 'src/a.js', 'export const a = 1;\n');
  g(p, 'add', '-A'); g(p, 'commit', '-qm', 'base');
  return p;
}

test('a commit is blocked while outputs fail', () => {
  const p = setup();
  write(p, 'src/a.js', 'export const a = 1;\nconsole.log(a);\n');
  const r = hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'git add -A && git commit -m wip' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /verify-before-commit[\s\S]*src\/a\.js:2/);
});

test('work committed during the session is still checked at "done"', () => {
  const p = setup();
  hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/src/a.js` } }); // session starts here
  write(p, 'src/a.js', 'export const a = 1;\nconsole.log(a);\n');
  g(p, 'add', '-A'); g(p, 'commit', '-qm', 'sneaky'); // committed outside the hook
  const stop = hook(p, 'stop', {});
  assert.equal(stop.code, 2, 'stop must catch the committed console.log');
  assert.match(stop.err, /src\/a\.js:2/);
});
