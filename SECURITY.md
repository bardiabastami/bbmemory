# BBmemory security model

BBmemory must never become a door into anyone's files.

**What it can read:** only files inside the project folder that contains `.bbmemory/`. Paths are resolved to real paths and refused if they leave the project. Symlinks are never followed. Files over 1 MB and binary files are skipped. The importer reads only known instruction files (AGENTS.md, CLAUDE.md, ...) inside the project, never home-folder memory.

**What it sends:** nothing. There is no network code (tests enforce that `http`, `https`, `net`, `fetch` are absent). The only subprocess is `git`, run without a shell, to list changed files.

**What it stores:** `.bbmemory/rules.json` (the rules), `log.jsonl` (time, tool name, rule tags only: no commands, paths or contents) and `last-verify.json`. Log and state are git-ignored by default.

**Rules are data, never code.** Each rule is one of a fixed set of primitives with parameters. Regexes are length-limited and patterns that can hang (nested repeats) are refused.

**Tamper guard.** Through the hooks, an agent may add rules but may not edit `.bbmemory/` files, run `bbmemory remove/disable`, change `.bbmemory/` with shell commands, or remove the BBmemory hooks from `.claude/settings.json`. Only a human, in their own terminal, removes rules. This is a guard, not a sandbox: a determined agent with unrestricted shell access could still find a way around it, so keep your agent's own permission settings tight.

**Failure mode.** If BBmemory itself errors, the hook lets the action through (fail-open) and prints a warning, so a bug never locks you out of your project.

**Starter pack** (`init --secrets`) blocks agents from reading `.env*` and private key files.
