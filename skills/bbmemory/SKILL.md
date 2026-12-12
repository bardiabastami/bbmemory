---
name: bbmemory
description: Use when a human corrects you, states a rule ("never…", "always…", "don't…"), or before you say a task is done in a project that has a .bbmemory/ folder. Turns corrections into enforced checks so you don't repeat mistakes.
---

# BBmemory: turn corrections into checks

1. **When the human corrects you** and the correction can be checked mechanically:
   - Run `bbmemory primitives` and pick the building block that fits.
   - Add the rule with `bbmemory add --json '{...}'`. Use a short id, a `message` that says what to do instead, and put the human's exact words in `source.text`.
   - Preview it: `bbmemory test-action --tool Bash --command "<example>"`.
   - If it can't be checked mechanically ("make it nicer"), don't force it into a rule. Keep it as guidance.
2. **Before you say "done":** run `bbmemory verify` and fix every problem it reports.
3. **If a human's request conflicts with a saved rule:** don't work around the rule. Tell the human and let them decide.
4. **Never** edit or delete `.bbmemory/`. Only humans remove rules.
