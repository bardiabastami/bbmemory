// Finds rule-like sentences in the instruction files agents already have, so they can become checks.
// Reads only known instruction files inside the project. Never reads home-folder memory.
import { readText } from './paths.js';

export const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursorrules', '.windsurfrules', '.github/copilot-instructions.md'];

const RULE_WORDS = /\b(never|always|must|must not|don't|do not|avoid|only|no more than|at most|before|required?)\b/i;

const HINTS = [
  [/\b(push|commit|merge|rebase|deploy|publish|rm -rf|delete|drop)\b/i, 'deny_command or require_prior'],
  [/\b(test|lint|build|typecheck)\b.*\b(before|first)\b|\b(before|first)\b.*\b(test|lint|build)\b/i, 'require_prior'],
  [/\b(edit|touch|modify|change|read|open)\b.*\b(file|folder|dir|\.env|migration|config)/i, 'deny_path'],
  [/\b(per day|a day|per week|times|at most|no more than|max(imum)?)\b/i, 'limit_count'],
  [/\b(lines?|long|length)\b/i, 'max_lines'],
  [/\b(json)\b/i, 'valid_json'],
  [/\b(include|contain|header|must have|always add)\b/i, 'required_text'],
  [/\b(never (use|write|say|mention|include)|no |don't use|do not use|avoid)\b/i, 'banned_text'],
];

export function scanInstructions(root) {
  const found = [];
  for (const file of INSTRUCTION_FILES) {
    const text = readText(root, file);
    if (text == null) continue;
    let inBlock = false;
    text.split('\n').forEach((raw, i) => {
      if (raw.includes('<!-- bbmemory:start -->')) inBlock = true;
      if (raw.includes('<!-- bbmemory:end -->')) { inBlock = false; return; }
      if (inBlock) return;
      const line = raw.replace(/^[\s>*\-+\d.)]+/, '').trim();
      if (line.length < 8 || line.length > 300 || !RULE_WORDS.test(line)) return;
      const hint = HINTS.find(([rx]) => rx.test(line));
      found.push({ file, line: i + 1, text: line, suggested_primitive: hint ? hint[1] : 'review (may be a judgement call, keep as guidance)' });
    });
  }
  return found;
}
