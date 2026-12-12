#!/usr/bin/env node
// BBmemory - every correction becomes a check your AI agent can't forget.
// by Bardia Bastami - https://bardiabastami.com
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIR, findRoot } from '../src/paths.js';
import { PRIMITIVES } from '../src/primitives.js';
import { loadBook, saveBook, addRule, emptyBook, rulesPath } from '../src/rules.js';
import { checkAction, verify, formatReport, formatViolations, bumpStopAttempts, sessionStart, removedRules, markRemovalWarned, MAX_STOP_RETRIES } from '../src/engine.js';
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

// The hook must point at a copy of BBmemory that won't disappear. A project-local install is best;
// a copy inside the npx cache can be deleted at any time, which would silently switch checks off.
function hookCommand(root, sub) {
  if (opt('hook-cmd')) return `${opt('hook-cmd')} hook ${sub}`;
  if (fs.existsSync(path.join(root, 'node_modules', 'bbmemory', 'bin', 'bbmemory.js'))) return `node "$CLAUDE_PROJECT_DIR/node_modules/bbmemory/bin/bbmemory.js" hook ${sub}`;
  return `node "${SELF}" hook ${sub}`;
}
const IN_NPX_CACHE = /[\\/]_npx[\\/]/.test(SELF);
const OUR_HOOK = /bbmemory(\.js)?"?\s+hook\s+(pre|stop)\b/;

function readClaudeSettings(root) {
  const p = path.join(root, '.claude', 'settings.json');
  if (!fs.existsSync(p)) return {};
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch { die(`.claude/settings.json is not plain JSON (comments or a typo?). Fix it, then run init again. Nothing was changed.`); }
}

// True if the BBmemory Claude Code plugin is switched on for this user or project (its hooks then run already).
function pluginEnabled(root, projectSettings) {
  const sources = [projectSettings || {}];
  for (const f of [path.join(os.homedir(), '.claude', 'settings.json'), path.join(root, '.claude', 'settings.local.json')]) {
    try { sources.push(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch {}
  }
  let on = false;
  for (const s of sources) for (const [k, v] of Object.entries(s.enabledPlugins || {})) if (/^bbmemory@/.test(k)) on = v === true;
  return on;
}

function installClaudeHooks(root, s) {
  const p = path.join(root, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  s.hooks = s.hooks || {};
  const put = (event, entry) => {
    // Remove only BBmemory's own earlier entries; leave every other hook alone.
    s.hooks[event] = (s.hooks[event] || []).map(e => ({ ...e, hooks: (e.hooks || []).filter(h => !OUR_HOOK.test(h.command || '')) }))
      .filter(e => e.hooks.length);
    s.hooks[event].push(entry);
  };
  put('PreToolUse', { matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit|Read|Grep|Glob', hooks: [{ type: 'command', command: hookCommand(root, 'pre') }] });
  put('Stop', { hooks: [{ type: 'command', command: hookCommand(root, 'stop') }] });
  fs.writeFileSync(p, JSON.stringify(s, null, 2) + '\n');
}

const STARTER_SECRETS = [
  { id: 'protect-env-files', primitive: 'deny_path', params: { glob: ['.env', '.env.*', '**/.env', '**/.env.*'], tools: ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'MultiEdit'] }, message: 'Do not open or change .env files; ask the human for the value you need.', source: { type: 'starter-pack', text: 'secrets' } },
  { id: 'protect-keys', primitive: 'deny_path', params: { glob: ['**/*.pem', '**/*.key', '**/id_rsa*', '**/id_ed25519*'], tools: ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'MultiEdit'] }, message: 'Do not open private key files.', source: { type: 'starter-pack', text: 'secrets' } },
  { id: 'protect-secrets-shell', primitive: 'deny_command', params: { pattern: '\\b(cat|less|more|head|tail|grep|rg|awk|sed|strings|xxd|od|base64|cp|scp|source|nl|bat|sort|diff|open|curl)\\b[^|;&]*(\\.env\\b|\\.pem\\b|\\.key\\b|id_rsa|id_ed25519)', flags: 'i' }, message: 'Do not print or copy secret files from the shell; ask the human.', source: { type: 'starter-pack', text: 'secrets' } },
];

function parseParams() {
  const params = {};
  args.forEach((a, i) => {
    if (a !== '--param') return;
    const [k, ...v] = (args[i + 1] || '').split('=');
    let val = v.join('=');
    if (/^-?\d+(\.\d+)?$/.test(val)) val = Number(val);
    else if (['glob', 'tools', 'files'].includes(k) && val.includes(',')) val = val.split(',');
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
  bbmemory replace --json '<rule>'       (humans only) change an existing rule
  bbmemory hook pre|stop                 used by agent hooks (reads JSON on stdin)`);
}

switch (cmd) {
  case 'init': {
    const root = path.resolve(opt('dir') || process.cwd());
    const settings = flag('claude') ? readClaudeSettings(root) : null; // fail before changing anything
    if (!fs.existsSync(rulesPath(root))) saveBook(root, emptyBook());
    fs.writeFileSync(path.join(root, DIR, '.gitignore'), 'log.jsonl\nstate.json\nlast-verify.json\n');
    if (flag('secrets')) for (const r of STARTER_SECRETS) addRule(root, r, { replace: true });
    const files = [];
    if (addInstructions(root, 'AGENTS.md')) files.push('AGENTS.md');
    if (flag('claude')) {
      if (fs.existsSync(path.join(root, 'CLAUDE.md')) && addInstructions(root, 'CLAUDE.md')) files.push('CLAUDE.md');
      if (pluginEnabled(root, settings)) {
        files.push('(hooks come from the BBmemory plugin, so .claude/settings.json was left alone)');
      } else {
        installClaudeHooks(root, settings);
        files.push('.claude/settings.json (hooks)');
      }
      if (IN_NPX_CACHE && !opt('hook-cmd')) process.stderr.write('Warning: BBmemory is running from the npx cache, which can be cleared. Install it in the project (npm i -D bbmemory) and run init again so the hooks keep working.\n');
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
  case 'add':
  case 'replace': {
    const root = needRoot();
    let input;
    try {
      if (opt('json')) input = JSON.parse(opt('json'));
      else input = { id: args[0], primitive: opt('primitive'), params: parseParams(), message: opt('message'), severity: opt('severity'), source: opt('from') ? { type: 'correction', text: opt('from') } : undefined };
      const r = addRule(root, input, { replace: cmd === 'replace' });
      console.log(`${cmd === 'replace' ? 'Replaced' : 'Added'} rule "${r.id}" (${r.primitive}, ${r.kind}). It applies from the next action.`);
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
    const res = checkAction(root, tool, input, { dry: true });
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
    // Prefer the project folder Claude Code reports, so a rulebook in a sub-folder can't override it.
    const root = (process.env.CLAUDE_PROJECT_DIR && findRoot(process.env.CLAUDE_PROJECT_DIR)) || findRoot(payload.cwd || process.cwd());
    if (!root) process.exit(0);
    try {
      if (args[0] === 'pre') {
        sessionStart(root, payload.session_id || 'default');
        const res = checkAction(root, payload.tool_name, payload.tool_input || {}, { eventId: payload.tool_use_id });
        if (!res.allowed) { process.stderr.write(formatViolations(res.violations) + '\n'); process.exit(2); }
        process.exit(0);
      }
      if (args[0] === 'stop') {
        const session = payload.session_id || 'default';
        const start = sessionStart(root, session);
        const gone = removedRules(root, session);
        if (gone.length && !start.warned) {
          markRemovalWarned(root, session);
          process.stderr.write(`BBmemory: these rules were removed or switched off during this session: ${gone.join(', ')}. Tell the human exactly what happened before you finish.\n`);
          process.exit(2);
        }
        const rep = verify(root, { base: start.commit });
        const newTurn = !payload.stop_hook_active;
        if (rep.pass) { bumpStopAttempts(root, session, { reset: true }); process.exit(0); }
        const n = bumpStopAttempts(root, session, { newTurn });
        if (n > MAX_STOP_RETRIES) { bumpStopAttempts(root, session, { reset: true }); process.stderr.write('BBmemory: still failing after several fixes; tell the human what is left.\n' + formatReport(rep) + '\n'); process.exit(0); }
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
