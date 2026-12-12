// Trusted building blocks. A rule = one primitive + parameters. Agents compose rules; they never write code.
import { matchGlob, readText } from './paths.js';
import { rxTest, rxLines, relForms, segments } from './safety.js';

export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
export const READ_TOOLS = ['Read', 'Grep', 'Glob'];

export function toolPath(input = {}) {
  return input.file_path || input.notebook_path || input.path || null;
}

function commandOf(tool, input) {
  return tool === 'Bash' && typeof input?.command === 'string' ? input.command : null;
}

// True if any simple segment of the command starts with the pattern (so "echo npm test" doesn't count as running tests).
function segmentStarts(pattern, flags, cmd) {
  return segments(cmd).some(seg => rxTest(`^(?:${pattern})`, flags, seg));
}

const P = r => [r.params.pattern, r.params.flags || ''];

export const PRIMITIVES = {
  // ---------- ACTIONS: checked before a tool runs ----------
  deny_command: {
    kind: 'action',
    doc: 'Block shell commands that match a regex anywhere in the command. e.g. never push to main.',
    params: {
      pattern: { required: true, regex: true, doc: 'regex tested against the whole shell command' },
      flags: { doc: 'regex flags, e.g. "i"' },
    },
    check(r, { tool, input }) {
      const cmd = commandOf(tool, input);
      return cmd && rxTest(...P(r), cmd) ? { detail: 'command matched ' + r.params.pattern } : null;
    },
  },
  deny_path: {
    kind: 'action',
    doc: 'Block tools from touching files that match a glob (symlinks and letter case are resolved). e.g. never edit migrations/**, never read .env.',
    params: {
      glob: { required: true, doc: 'glob or list, project-relative, e.g. "migrations/**" or ".env*"' },
      tools: { doc: `tools to block, default ${WRITE_TOOLS.join(',')}; add Read,Grep,Glob to block reading` },
    },
    check(r, { tool, input, root }) {
      const tools = r.params.tools || WRITE_TOOLS;
      if (!tools.includes(tool)) return null;
      const p = toolPath(input);
      if (!p) return null;
      const hit = relForms(root, p).find(rel => matchGlob(r.params.glob, rel));
      return hit ? { detail: `${tool} on ${hit}` } : null;
    },
  },
  require_prior: {
    kind: 'action',
    doc: 'Before a trigger command runs, a required command must have run since the last file change. e.g. run tests before git commit. Matches the start of each command part, so "echo npm test" does not count.',
    params: {
      trigger: { required: true, regex: true, doc: 'regex for the command that needs a prior step, e.g. "git commit"' },
      required: { required: true, regex: true, doc: 'regex for the step that must come first, e.g. "npm (run )?test"' },
      since: { doc: '"last_edit" (default) or "session"' },
      flags: { doc: 'regex flags' },
    },
    tags(r, { tool, input }) {
      const cmd = commandOf(tool, input);
      return cmd && segmentStarts(r.params.required, r.params.flags || '', cmd) ? [`${r.id}:required`] : [];
    },
    check(r, { tool, input, history }) {
      const cmd = commandOf(tool, input);
      if (!cmd || !segmentStarts(r.params.trigger, r.params.flags || '', cmd)) return null;
      // The required step inside this same command counts if it comes before the trigger.
      const segs = segments(cmd);
      const ti = segs.findIndex(s => rxTest(`^(?:${r.params.trigger})`, r.params.flags || '', s));
      if (segs.slice(0, ti).some(s => rxTest(`^(?:${r.params.required})`, r.params.flags || '', s))) return null;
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
      max: { required: true, doc: 'how many times are allowed in the window (1 to 50000)' },
      window_hours: { required: true, doc: 'size of the window in hours (1 to 744 = 31 days)' },
      flags: { doc: 'regex flags' },
    },
    tags(r, { tool, input }) {
      const cmd = commandOf(tool, input);
      return cmd && rxTest(...P(r), cmd) ? [`${r.id}:hit`] : [];
    },
    check(r, { tool, input, history, now }) {
      const cmd = commandOf(tool, input);
      if (!cmd || !rxTest(...P(r), cmd)) return null;
      const since = now - Number(r.params.window_hours) * 3600_000;
      const n = history.filter(e => e.tags?.includes(`${r.id}:hit`) && Date.parse(e.t) >= since).length;
      return n >= Number(r.params.max) ? { detail: `${n} already in the last ${r.params.window_hours}h (max ${r.params.max})` } : null;
    },
  },

  // ---------- OUTPUTS: checked before every commit and before "done" ----------
  // Reports name the file and line only - never the file's content - so checks can't leak secrets.
  banned_text: {
    kind: 'output',
    doc: 'Files matching a glob must not contain a regex. e.g. no console.log in src/**.',
    params: {
      pattern: { required: true, regex: true, doc: 'regex that must not appear (checked line by line)' },
      files: { doc: 'glob or list of globs (default "**")' },
      flags: { doc: 'regex flags' },
    },
    verify(r, { root, files }) {
      const out = [];
      for (const f of files.filter(f => matchGlob(r.params.files || '**', f))) {
        const text = readText(root, f);
        if (text == null) continue;
        for (const line of rxLines(...P(r), text)) out.push({ file: f, line, detail: `matches ${r.params.pattern}` });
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
      const out = [];
      for (const f of files.filter(f => matchGlob(r.params.files, f))) {
        const text = readText(root, f);
        if (text != null && !rxTest(...P(r), text)) out.push({ file: f, detail: `missing ${r.params.pattern}` });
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
    doc: 'A file must exist in the project. e.g. keep CHANGELOG.md.',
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
        try { JSON.parse(text); } catch (e) {
          const pos = /position (\d+)/.exec(e.message);
          out.push({ file: f, detail: 'invalid JSON' + (pos ? ` near character ${pos[1]}` : '') });
        }
      }
      return out;
    },
  },
};
