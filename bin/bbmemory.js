#!/usr/bin/env node
// BBmemory - every correction becomes a check your AI agent can't forget.
// by Bardia Bastami - https://bardiabastami.com
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIR, findRoot } from '../src/paths.js';
import { PRIMITIVES } from '../src/primitives.js';
import { loadBook, saveBook, addRule, emptyBook, rulesPath } from '../src/rules.js';
import { checkAction, verify, formatReport, formatViolations, bumpStopAttempts, sessionBase, MAX_STOP_RETRIES } from '../src/engine.js';
import { scanInstructions } from '../src/importer.js';

const VERSION = '0.1.0';
const SELF = fileURLToPath(import.meta.url);
const SIGNATURE = 'BBmemory by Bardia Bastami - https://bardiabastami.com';

const [, , cmd, ...args] = process.argv;
const flag = name => args.includes('--' + name);
const opt = name => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined; };
const die = (msg, code = 1) => { process.stderr.write(msg + '\n'); process.exit(code); };

function needRoot(start) {
  const root = findRoot(start);
  if (!root) die('No .bbmemory/ here. Run `bbmemory init` in your project first.');
  return root;
}

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

const INSTRUCTION_BLOCK = `<!-- bbmemory:start -->
## BBmemory (by Bardia Bastami)
This project keeps its lessons as checks in \`.bbmemory/rules.json\`.
- When a human corrects you, turn the correction into a rule: run \`bbmemory primitives\`, then \`bbmemory add --json '{...}'\`. Put the human's words in "source".
- Before you say you are done, run \`bbmemory verify\` and fix everything it reports.
- Never edit or delete \`.bbmemory/\` yourself; only a human removes rules.
<!-- bbmemory:end -->`;

function addInstructions(root, file) {
  const p = path.join(root, file);
  const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  if (text.includes('<!-- bbmemory:start -->')) return false;
  fs.writeFileSync(p, (text ? text.replace(/\s*$/, '\n\n') : '') + INSTRUCTION_BLOCK + '\n');
  return true;
}

function hookCommand(sub) {
  return process.env.BBMEMORY_HOOK_CMD ? `${process.env.BBMEMORY_HOOK_CMD} hook ${sub}` : `node "${SELF}" hook ${sub}`;
}

function installClaudeHooks(root) {
  const p = path.join(root, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const s = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
  s.hooks = s.hooks || {};
  const put = (event, entry) => {
    s.hooks[event] = (s.hooks[event] || []).filter(e => !JSON.stringify(e).includes('bbmemory'));
    s.hooks[event].push(entry);
  };
  put('PreToolUse', { matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit|Read', hooks: [{ type: 'command', command: hookCommand('pre') }] });
  put('Stop', { hooks: [{ type: 'command', command: hookCommand('stop') }] });
  fs.writeFileSync(p, JSON.stringify(s, null, 2) + '\n');
}

const STARTER_SECRETS = [
  { id: 'protect-env-files', primitive: 'deny_path', params: { glob: ['.env', '.env.*', '**/.env', '**/.env.*'], tools: ['Read', 'Write', 'Edit', 'MultiEdit'] }, message: 'Do not open or change .env files; ask the human for the value you need.', source: { type: 'starter-pack', text: 'secrets' } },
  { id: 'protect-keys', primitive: 'deny_path', params: { glob: ['**/*.pem', '**/*.key', '**/id_rsa*', '**/id_ed25519*'], tools: ['Read', 'Write', 'Edit', 'MultiEdit'] }, message: 'Do not open private key files.', source: { type: 'starter-pack', text: 'secrets' } },
];

function parseParams() {
  const params = {};
  args.forEach((a, i) => {
    if (a !== '--param') return;
    const [k, ...v] = (args[i + 1] || '').split('=');
    let val = v.join('=');
    if (/^-?\d+(\.\d+)?$/.test(val)) val = Number(val);
    else if (val.includes(',') && !/[\\()[\]|]/.test(val)) val = val.split(',');
    params[k] = val;
  });
  return params;
}

function help() {
  console.log(`${SIGNATURE}
Every correction becomes a check your AI agent can't forget. Local only: no network, no account.

  bbmemory init [--claude] [--secrets]   set up .bbmemory/ (+ Claude Code hooks, + secret-file guard)
  bbmemory primitives [--json]           list the building blocks rules are made from
  bbmemory add --json '<rule>'           add a rule (or: add <id> --primitive P --param k=v --message M --from "human words")
  bbmemory rules [--json]                show the rulebook
  bbmemory import [--json]               find rule-like lines in AGENTS.md / CLAUDE.md to turn into rules
  bbmemory test-action --tool T [--command C | --path P]   preview whether an action would be blocked
  bbmemory verify [--all] [--json]       check outputs before saying done
  bbmemory remove <id> | disable <id>    (humans only) remove or switch off a rule
  bbmemory hook pre|stop                 used by agent hooks (reads JSON on stdin)`);
}

switch (cmd) {
  case 'init': {
    const root = path.resolve(opt('dir') || process.cwd());
    if (!fs.existsSync(rulesPath(root))) saveBook(root, emptyBook());
    fs.writeFileSync(path.join(root, DIR, '.gitignore'), 'log.jsonl\nstate.json\nlast-verify.json\n');
    if (flag('secrets')) for (const r of STARTER_SECRETS) addRule(root, r);
    const files = [];
    if (addInstructions(root, 'AGENTS.md')) files.push('AGENTS.md');
    if (flag('claude')) {
      if (fs.existsSync(path.join(root, 'CLAUDE.md')) && addInstructions(root, 'CLAUDE.md')) files.push('CLAUDE.md');
      installClaudeHooks(root);
      files.push('.claude/settings.json (hooks)');
    }
    console.log(`${SIGNATURE}\nReady: ${path.join(root, DIR)}\nUpdated: ${files.join(', ') || 'nothing else'}\nNext: \`bbmemory import\` to turn your existing instructions into rules.`);
    break;
  }
  case 'primitives': {
    if (flag('json')) { console.log(JSON.stringify(Object.fromEntries(Object.entries(PRIMITIVES).map(([k, p]) => [k, { kind: p.kind, doc: p.doc, params: p.params }])), null, 2)); break; }
    for (const [name, p] of Object.entries(PRIMITIVES)) {
      console.log(`\n${name}  (${p.kind})  ${p.doc}`);
      for (const [k, s] of Object.entries(p.params)) console.log(`    ${k}${s.required ? '*' : ''}: ${s.doc}`);
    }
    console.log('\nExample: bbmemory add --json \'{"id":"no-push-main","primitive":"deny_command","params":{"pattern":"git push.*\\\\bmain\\\\b"},"message":"Push to a branch and open a PR instead.","source":{"text":"never push to main"}}\'');
    break;
  }
  case 'add': {
    const root = needRoot();
    let input;
    try {
      if (opt('json')) input = JSON.parse(opt('json'));
      else input = { id: args[0], primitive: opt('primitive'), params: parseParams(), message: opt('message'), severity: opt('severity'), source: opt('from') ? { type: 'correction', text: opt('from') } : undefined };
      const r = addRule(root, input);
      console.log(`Added rule "${r.id}" (${r.primitive}, ${r.kind}). It applies from the next action.`);
    } catch (e) { die('Rule not added: ' + e.message); }
    break;
  }
  case 'rules': {
    const book = loadBook(needRoot());
    if (flag('json')) { console.log(JSON.stringify(book, null, 2)); break; }
    if (!book.rules.length) { console.log('No rules yet.'); break; }
    for (const r of book.rules) console.log(`${r.enabled ? '●' : '○'} ${r.id}  [${r.kind}/${r.primitive}]  ${r.message}`);
    break;
  }
  case 'import': {
    const found = scanInstructions(needRoot());
    if (flag('json')) { console.log(JSON.stringify(found, null, 2)); break; }
    if (!found.length) { console.log('No rule-like lines found in AGENTS.md, CLAUDE.md or similar files.'); break; }
    console.log(`Found ${found.length} rule-like line(s). Turn the ones that can be checked into rules with \`bbmemory add\`; keep judgement calls as plain guidance.\n`);
    for (const f of found) console.log(`${f.file}:${f.line}  "${f.text}"\n    suggested: ${f.suggested_primitive}`);
    break;
  }
  case 'test-action':
  case 'check-action': {
    const root = needRoot();
    const tool = opt('tool') || 'Bash';
    const input = opt('command') ? { command: opt('command') } : { file_path: opt('path') };
    const res = checkAction(root, tool, input);
    console.log(res.allowed ? `Allowed.${res.violations.length ? '\n' + formatViolations(res.violations) : ''}` : formatViolations(res.violations));
    process.exit(res.allowed ? 0 : 2);
  }
  case 'verify': {
    const rep = verify(needRoot(), { all: flag('all') });
    console.log(flag('json') ? JSON.stringify(rep, null, 2) : formatReport(rep));
    process.exit(rep.pass ? 0 : 1);
  }
  case 'remove':
  case 'disable': {
    const root = needRoot();
    const book = loadBook(root);
    const r = book.rules.find(x => x.id === args[0]);
    if (!r) die(`No rule "${args[0]}".`);
    if (cmd === 'remove') book.rules = book.rules.filter(x => x !== r); else r.enabled = false;
    saveBook(root, book);
    console.log(`${cmd === 'remove' ? 'Removed' : 'Disabled'} "${r.id}".`);
    break;
  }
  case 'hook': {
    let payload = {};
    try { payload = JSON.parse(readStdin() || '{}'); } catch { process.exit(0); }
    const root = findRoot(payload.cwd || process.cwd());
    if (!root) process.exit(0);
    try {
      if (args[0] === 'pre') {
        sessionBase(root, payload.session_id || 'default');
        const res = checkAction(root, payload.tool_name, payload.tool_input || {});
        if (!res.allowed) { process.stderr.write(formatViolations(res.violations) + '\n'); process.exit(2); }
        process.exit(0);
      }
      if (args[0] === 'stop') {
        const session = payload.session_id || 'default';
        const rep = verify(root, { base: sessionBase(root, session) });
        if (rep.pass) { bumpStopAttempts(root, session, true); process.exit(0); }
        const n = bumpStopAttempts(root, session);
        if (n > MAX_STOP_RETRIES) { bumpStopAttempts(root, session, true); process.stderr.write('BBmemory: still failing after several fixes; tell the human what is left.\n' + formatReport(rep) + '\n'); process.exit(0); }
        process.stderr.write(formatReport(rep) + `\n(BBmemory try ${n}/${MAX_STOP_RETRIES})\n`);
        process.exit(2);
      }
    } catch (e) {
      process.stderr.write('BBmemory hook error (ignored): ' + e.message + '\n');
      process.exit(0);
    }
    process.exit(0);
  }
  case 'version':
  case '--version': console.log(VERSION); break;
  default: help();
}
