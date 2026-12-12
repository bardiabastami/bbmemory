// Regression tests for every issue found in the independent review (12 Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { project, run, hook, write } from './helpers.js';

const bash = (p, command, extra = {}) => hook(p, 'pre', { tool_name: 'Bash', tool_input: { command }, ...extra }).code;
const addPush = p => run(p, ['add', '--json', JSON.stringify({ id: 'no-push', primitive: 'deny_command', params: { pattern: 'git push' }, message: 'm' })]);

test('#1 add cannot overwrite, disable or weaken an existing rule', () => {
  const p = project(); addPush(p);
  const r = run(p, ['add', '--json', JSON.stringify({ id: 'no-push', primitive: 'deny_command', params: { pattern: 'git push' }, message: 'm', enabled: false })]);
  assert.equal(r.code, 1); assert.match(r.err, /already exists/);
  run(p, ['add', '--json', JSON.stringify({ id: 'new-off', primitive: 'deny_command', params: { pattern: 'xyz' }, message: 'm', enabled: false })]);
  assert.equal(bash(p, 'xyz'), 2, 'a new rule always starts switched on');
  assert.equal(bash(p, 'git push'), 2);
  assert.equal(bash(p, 'bbmemory replace --json {}'), 2, 'replace is human-only');
});

test('#2 agents cannot re-run init (and the env-var hook override is gone)', () => {
  const p = project();
  assert.equal(bash(p, 'BBMEMORY_HOOK_CMD=true bbmemory init --claude'), 2);
  assert.equal(bash(p, 'npx bbmemory@latest init --claude'), 2);
});

test('#3 settings files are human-only: any write route is blocked', () => {
  const p = project(); run(p, ['init', '--claude']);
  const W = (f, content) => hook(p, 'pre', { tool_name: 'Write', tool_input: { file_path: `${p}/${f}`, content } }).code;
  assert.equal(W('.claude/settings.local.json', '{"disableAllHooks":true}'), 2);
  assert.equal(W('.claude/settings.json', '{"hooks":{},"x":"bbmemory"}'), 2);
  assert.equal(W('.claude/SETTINGS.json', '{}'), 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Edit', tool_input: { file_path: `${p}/.claude/settings.json`, old_string: '"PreToolUse"', new_string: '"PreToolUseX"' } }).code, 2);
  assert.equal(bash(p, "echo '{}' > .claude/settings.json"), 2);
  assert.equal(bash(p, 'echo disableAllHooks'), 2);
});

test('#4 case, symlink and path-alias tricks cannot reach .bbmemory', () => {
  const p = project();
  const W = f => hook(p, 'pre', { tool_name: 'Write', tool_input: { file_path: f, content: '{}' } }).code;
  assert.equal(W(`${p}/.BBMEMORY/rules.json`), 2);
  assert.equal(W(`${p}/sub/.bbmemory/rules.json`), 2, 'no nested rulebooks either');
  fs.symlinkSync('.bbmemory', path.join(p, 'l'));
  assert.equal(W(`${p}/l/rules.json`), 2);
  if (p.startsWith('/private/')) assert.equal(hook(p.replace('/private', ''), 'pre', { tool_name: 'Write', tool_input: { file_path: `${p}/.bbmemory/rules.json`, content: '{}' } }).code, 2);
});

test('#5 shell spellings that change .bbmemory are blocked', () => {
  const p = project();
  for (const c of ['rm -rf .bbm*', 'rm -rf .bb"memory"', 'cd .bbmemory && unlink rules.json', 'git checkout -- .bbmemory/rules.json',
    'node --eval "require(\'fs\').writeFileSync(\'.bbmemory/rules.json\',\'{}\')"', 'npx bbmemory@latest remove x', 'bbmemory "remove" x',
    'B=bbmemory; $B remove x', 'rm -rf .b?memory', 'find . -name rules.json -path "*.bbmemory*" -delete', 'rm -rf .*']) {
    assert.equal(bash(p, c), 2, c);
  }
  for (const c of ['cat .bbmemory/rules.json 2>/dev/null', 'cp .babelrc .babelrc.bak', 'bbmemory add --json x', 'ls -la']) {
    assert.equal(bash(p, c), 0, `should be allowed: ${c}`);
  }
});

test('#5b removed rules are detected at "done" even if the guard is bypassed', () => {
  const p = project(); addPush(p);
  bash(p, 'ls'); // session starts with no-push on
  run(p, ['remove', 'no-push']); // simulates a bypass the guard missed
  const s = hook(p, 'stop', {});
  assert.equal(s.code, 2); assert.match(s.err, /removed or switched off.*no-push/);
  assert.equal(hook(p, 'stop', {}).code, 0, 'warns once, then lets the agent report to the human');
});

test('#6 a sub-folder rulebook cannot override the project one', () => {
  const p = project(); addPush(p);
  fs.mkdirSync(`${p}/sub/.bbmemory`, { recursive: true });
  fs.writeFileSync(`${p}/sub/.bbmemory/rules.json`, '{"bbmemory":"0.1","rules":[]}');
  const r = run(`${p}/sub`, ['hook', 'pre'], JSON.stringify({ cwd: `${p}/sub`, session_id: 's', tool_name: 'Bash', tool_input: { command: 'git push' } }));
  // without CLAUDE_PROJECT_DIR the nearest rulebook is used; with it, the project one wins:
  const { spawnSync } = require_();
  const r2 = spawnSync('node', [path.resolve('bin/bbmemory.js'), 'hook', 'pre'], { cwd: `${p}/sub`, input: JSON.stringify({ cwd: `${p}/sub`, session_id: 's', tool_name: 'Bash', tool_input: { command: 'git push' } }), env: { ...process.env, CLAUDE_PROJECT_DIR: p }, encoding: 'utf8' });
  assert.equal(r2.status, 2);
  assert.ok(r.code === 0 || r.code === 2);
});
import * as cp from 'node:child_process';
function require_() { return cp; }

test('#7 secrets: reports never print file content; shell, case and symlink reads are blocked', () => {
  const p = project(); run(p, ['init', '--secrets']);
  write(p, '.env', 'API_KEY=sk-live-SECRET123\n');
  write(p, 'conf.json', 'sk-live-SECRET123 {');
  run(p, ['add', '--json', JSON.stringify({ id: 'leak', primitive: 'banned_text', params: { pattern: '.', files: '.env' }, message: 'm' })]);
  run(p, ['add', '--json', JSON.stringify({ id: 'leak2', primitive: 'valid_json', params: { files: '*.json' }, message: 'm' })]);
  const out = run(p, ['verify', '--all']).out + fs.readFileSync(`${p}/.bbmemory/last-verify.json`, 'utf8');
  assert.ok(!out.includes('SECRET123'), 'no secret in output');
  assert.equal(bash(p, 'cat .env'), 2);
  assert.equal(bash(p, 'grep KEY config/.ENV'), 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/.ENV` } }).code, 2);
  fs.symlinkSync('.env', `${p}/innocent.txt`);
  assert.equal(hook(p, 'pre', { tool_name: 'Read', tool_input: { file_path: `${p}/innocent.txt` } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Grep', tool_input: { pattern: 'KEY', path: `${p}/.env` } }).code, 2);
});

test('#8 catastrophic regexes are stopped, never hang the agent', () => {
  const p = project();
  for (const pat of ['((a+))+$', '(a|a)+$', '(a|aa)*$']) {
    const fs_ = fs;
    const book = JSON.parse(fs_.readFileSync(`${p}/.bbmemory/rules.json`, 'utf8'));
    book.rules = [{ id: 'evil', kind: 'action', primitive: 'deny_command', params: { pattern: pat }, message: 'm', severity: 'error', enabled: true }];
    fs_.writeFileSync(`${p}/.bbmemory/rules.json`, JSON.stringify(book)); // a malicious cloned rulebook
    const t = Date.now();
    const code = bash(p, 'a'.repeat(40) + '!');
    assert.ok(Date.now() - t < 3000, `${pat} took too long`);
    assert.equal(code, 0, 'fails open with a warning instead of hanging');
  }
});

test('#9 require_prior is not fooled by test-action, echo, or Bash edits', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'tbc', primitive: 'require_prior', params: { trigger: 'git commit', required: 'npm (run )?test' }, message: 'm' })]);
  run(p, ['test-action', '--tool', 'Bash', '--command', 'npm test']);
  assert.equal(bash(p, 'git commit -m x'), 2, 'test-action is a dry run');
  bash(p, 'echo npm test');
  assert.equal(bash(p, 'git commit -m x'), 2, 'echo does not count');
  bash(p, 'npm test');
  bash(p, "sed -i '' s/a/b/ src/x.js");
  assert.equal(bash(p, 'git commit -m x'), 2, 'a shell edit means tests must run again');
  assert.equal(bash(p, 'npm test && git commit -m x'), 0, 'tests in the same command count');
});

test('#10 #11 monorepo sub-folder and odd file names are verified', () => {
  const p = project();
  execFileSync('git', ['init', '-q', p]);
  const app = `${p}/app`; fs.mkdirSync(app);
  run(app, ['init']);
  run(app, ['add', '--json', JSON.stringify({ id: 'nc', primitive: 'banned_text', params: { pattern: 'console\\.log' }, message: 'm' })]);
  for (const f of ['plain.js', 'café.js', 'we"ird.js', 'sp ace.js']) write(app, f, 'console.log(1)\n');
  const rep = JSON.parse(run(app, ['verify', '--json']).out);
  assert.equal(rep.scope, 'changed files');
  assert.deepEqual(rep.failures.map(f => f.file).sort(), ['café.js', 'plain.js', 'sp ace.js', 'we"ird.js'].sort());
});

test('#12 commit gate: real commits only', () => {
  const p = project({ git: true });
  run(p, ['add', '--json', JSON.stringify({ id: 'nc', primitive: 'banned_text', params: { pattern: 'console\\.log' }, message: 'm' })]);
  write(p, 'a.js', 'console.log(1)\n');
  assert.equal(bash(p, 'git -c user.name=x commit -m y'), 2);
  assert.equal(bash(p, 'git add . && git commit -m y'), 2);
  assert.equal(bash(p, 'git log --grep=commit'), 0);
  assert.equal(bash(p, 'git commit-tree HEAD^{tree}'), 0);
});

test('#14 init keeps other hooks and refuses broken settings without changing anything', () => {
  const p = project();
  write(p, '.claude/settings.json', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'audit-bbmemory-calls.sh' }] }] } }));
  run(p, ['init', '--claude']); run(p, ['init', '--claude']);
  const s = JSON.parse(fs.readFileSync(`${p}/.claude/settings.json`, 'utf8'));
  const cmds = s.hooks.PreToolUse.flatMap(e => e.hooks.map(h => h.command));
  assert.ok(cmds.includes('audit-bbmemory-calls.sh'));
  assert.equal(cmds.filter(c => /hook pre/.test(c)).length, 1, 'no duplicates');
  const q = fs.realpathSync(fs.mkdtempSync('/tmp/bbm-'));
  write(q, '.claude/settings.json', '{ // comment\n}');
  const r = run(q, ['init', '--claude']);
  assert.equal(r.code, 1); assert.ok(!fs.existsSync(`${q}/.bbmemory`), 'nothing changed'); assert.ok(!r.err.includes('    at '), 'no stack trace');
});

test('#16 --param with commas only splits list params', () => {
  const p = project();
  assert.equal(run(p, ['add', 'ab', '--primitive', 'deny_command', '--param', 'pattern=a,b', '--message', 'm']).code, 0);
  assert.equal(bash(p, 'echo a,b'), 2);
});

test('plugin: hooks do nothing in a project without a rulebook', () => {
  const dir = fs.realpathSync(fs.mkdtempSync('/tmp/bbm-none-'));
  const r = hook(dir, 'pre', { tool_name: 'Bash', tool_input: { command: 'git push' } });
  assert.equal(r.code, 0); assert.equal(r.err, '');
  assert.equal(hook(dir, 'stop', {}).code, 0);
  assert.ok(!fs.existsSync(`${dir}/.bbmemory`), 'nothing is created');
});

test('plugin: the same tool call logged twice (plugin + settings hooks) counts once', () => {
  const p = project();
  run(p, ['add', '--json', JSON.stringify({ id: 'lim', primitive: 'limit_count', params: { pattern: 'deploy', max: 2, window_hours: 24 }, message: 'm' })]);
  const once = id => hook(p, 'pre', { tool_name: 'Bash', tool_input: { command: 'deploy' }, tool_use_id: id }).code;
  assert.equal(once('a'), 0); assert.equal(once('a'), 0); assert.equal(once('b'), 0);
  assert.equal(once('c'), 2, 'third real deploy is blocked, the duplicate did not count');
});

test('plugin: agents cannot disable or tamper with installed plugins', () => {
  const p = project();
  for (const c of ['claude plugin disable bbmemory@bbmemory', 'claude plugins uninstall bbmemory', 'claude plugin marketplace remove bbmemory', 'rm -rf ~/.claude/plugins/cache/bbmemory']) {
    assert.equal(bash(p, c), 2, c);
  }
  assert.equal(hook(p, 'pre', { tool_name: 'Write', tool_input: { file_path: `${process.env.HOME}/.claude/plugins/cache/bbmemory/hooks/hooks.json`, content: '{}' } }).code, 2);
  assert.equal(hook(p, 'pre', { tool_name: 'Edit', tool_input: { file_path: `${process.env.HOME}/.claude/settings.json`, old_string: 'true', new_string: 'false' } }).code, 2);
  assert.equal(bash(p, 'claude plugin list'), 0);
});

test('plugin: init --claude leaves settings alone when the plugin is on', () => {
  const p = project();
  write(p, '.claude/settings.json', JSON.stringify({ enabledPlugins: { 'bbmemory@bbmemory': true } }));
  const r = run(p, ['init', '--claude']);
  assert.equal(r.code, 0); assert.match(r.out, /BBmemory plugin/);
  assert.equal(JSON.parse(fs.readFileSync(`${p}/.claude/settings.json`, 'utf8')).hooks, undefined);
});
