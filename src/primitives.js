// Trusted building blocks. A rule = one primitive + parameters. Agents compose rules; they never write code.
import path from 'node:path';
import { matchGlob, readText } from './paths.js';
import { safeRegex } from './rules.js';

export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

export function toolPath(input = {}) {
  return input.file_path || input.notebook_path || input.path || null;
}

function commandOf(tool, input) {
  return tool === 'Bash' && typeof input?.command === 'string' ? input.command : null;
}

const re = r => safeRegex(r.params.pattern, r.params.flags || '');

export const PRIMITIVES = {
  // ---------- ACTIONS: checked before a tool runs ----------
  deny_command: {
    kind: 'action',
    doc: 'Block shell commands that match a regex. e.g. never push to main.',
    params: {
      pattern: { required: true, regex: true, doc: 'regex tested against the shell command' },
      flags: { doc: 'regex flags, e.g. "i"' },
    },
    check(r, { tool, input }) {
      const cmd = commandOf(tool, input);
      return cmd && re(r).test(cmd) ? { detail: 'command matched ' + r.params.pattern } : null;
    },
  },
  deny_path: {
    kind: 'action',
    doc: 'Block a tool from touching files that match a glob. e.g. never edit migrations/**, never read .env.',
    params: {
      glob: { required: true, doc: 'glob, project-relative, e.g. "migrations/**" or ".env*"' },
      tools: { doc: `tools to block, default ${WRITE_TOOLS.join(',')}; add "Read" to block reading` },
    },
    check(r, { tool, input, root }) {
      const tools = r.params.tools || WRITE_TOOLS;
      if (!tools.includes(tool)) return null;
      const p = toolPath(input);
      if (!p) return null;
      const rel = path.relative(root, path.resolve(root, p));
      return matchGlob(r.params.glob, rel) ? { detail: `${tool} on ${rel}` } : null;
    },
  },
  require_prior: {
    kind: 'action',
    doc: 'Before a trigger command runs, a required command must have run (since the last file edit). e.g. run tests before git commit.',
    params: {
      trigger: { required: true, regex: true, doc: 'regex for the command that needs a prior step, e.g. "git commit"' },
      required: { required: true, regex: true, doc: 'regex for the step that must come first, e.g. "npm (run )?test"' },
      since: { doc: '"last_edit" (default) or "session"' },
      flags: { doc: 'regex flags' },
    },
    tags(r, { tool, input }) {
      const cmd = commandOf(tool, input);
      return cmd && safeRegex(r.params.required, r.params.flags || '').test(cmd) ? [`${r.id}:required`] : [];
    },
    check(r, { tool, input, history }) {
      const cmd = commandOf(tool, input);
      if (!cmd || !safeRegex(r.params.trigger, r.params.flags || '').test(cmd)) return null;
      let lastEdit = -1, lastReq = -1;
      history.forEach((e, i) => {
        if (e.tags?.includes('edit')) lastEdit = i;
        if (e.tags?.includes(`${r.id}:required`)) lastReq = i;
      });
      const ok = (r.params.since === 'session') ? lastReq >= 0 : lastReq > lastEdit && lastReq >= 0;
      return ok ? null : { detail: 'required step has not run since the last change' };
    },
  },
  limit_count: {
    kind: 'action',
    doc: 'Allow a matching command at most N times in a time window. e.g. max 2 deploys per day.',
    params: {
      pattern: { required: true, regex: true, doc: 'regex for the command being limited' },
      max: { required: true, doc: 'how many times are allowed in the window' },
      window_hours: { required: true, doc: 'size of the window in hours' },
      flags: { doc: 'regex flags' },
    },
    tags(r, { tool, input }) {
      const cmd = commandOf(tool, input);
      return cmd && re(r).test(cmd) ? [`${r.id}:hit`] : [];
    },
    check(r, { tool, input, history, now }) {
      const cmd = commandOf(tool, input);
      if (!cmd || !re(r).test(cmd)) return null;
      const since = now - Number(r.params.window_hours) * 3600_000;
      const n = history.filter(e => e.tags?.includes(`${r.id}:hit`) && Date.parse(e.t) >= since).length;
      return n >= Number(r.params.max) ? { detail: `${n} already in the last ${r.params.window_hours}h (max ${r.params.max})` } : null;
    },
  },

  // ---------- OUTPUTS: checked before the agent says "done" ----------
  banned_text: {
    kind: 'output',
    doc: 'Files matching a glob must not contain a regex. e.g. no console.log in src/**, no "lorem ipsum" in docs.',
    params: {
      pattern: { required: true, regex: true, doc: 'regex that must not appear' },
      files: { doc: 'glob or list of globs (default "**")' },
      flags: { doc: 'regex flags' },
    },
    verify(r, { root, files }) {
      const rx = re(r), out = [];
      for (const f of files.filter(f => matchGlob(r.params.files || '**', f))) {
        const text = readText(root, f);
        if (text == null) continue;
        text.split('\n').forEach((line, i) => {
          if (rx.test(line)) out.push({ file: f, line: i + 1, detail: `found: ${line.trim().slice(0, 120)}` });
        });
      }
      return out;
    },
  },
  required_text: {
    kind: 'output',
    doc: 'Every file matching a glob must contain a regex. e.g. every source file has a licence header.',
    params: {
      pattern: { required: true, regex: true, doc: 'regex that must appear' },
      files: { required: true, doc: 'glob or list of globs' },
      flags: { doc: 'regex flags' },
    },
    verify(r, { root, files }) {
      const rx = re(r), out = [];
      for (const f of files.filter(f => matchGlob(r.params.files, f))) {
        const text = readText(root, f);
        if (text != null && !rx.test(text)) out.push({ file: f, detail: `missing: ${r.params.pattern}` });
      }
      return out;
    },
  },
  max_lines: {
    kind: 'output',
    doc: 'Files matching a glob must stay under N lines. e.g. keep components under 300 lines.',
    params: {
      max: { required: true, doc: 'maximum number of lines' },
      files: { doc: 'glob or list of globs (default "**")' },
    },
    verify(r, { root, files }) {
      const out = [];
      for (const f of files.filter(f => matchGlob(r.params.files || '**', f))) {
        const text = readText(root, f);
        if (text == null) continue;
        const n = text.split('\n').length;
        if (n > Number(r.params.max)) out.push({ file: f, detail: `${n} lines, max ${r.params.max}` });
      }
      return out;
    },
  },
  required_file: {
    kind: 'output',
    doc: 'A file must exist in the project. e.g. every change keeps CHANGELOG.md.',
    params: { path: { required: true, doc: 'project-relative path' } },
    verify(r, { root }) {
      return readText(root, r.params.path) == null ? [{ file: r.params.path, detail: 'file is missing' }] : [];
    },
  },
  valid_json: {
    kind: 'output',
    doc: 'Files matching a glob must be valid JSON.',
    params: { files: { required: true, doc: 'glob or list of globs, e.g. "**/*.json"' } },
    verify(r, { root, files }) {
      const out = [];
      for (const f of files.filter(f => matchGlob(r.params.files, f))) {
        const text = readText(root, f);
        if (text == null) continue;
        try { JSON.parse(text); } catch (e) { out.push({ file: f, detail: 'invalid JSON: ' + e.message.slice(0, 120) }); }
      }
      return out;
    },
  },
};
