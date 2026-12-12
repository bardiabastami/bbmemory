# BBmemory security model

BBmemory must never become a door into anyone's files.

**What it can read:** only files inside the project folder that contains `.bbmemory/`. Paths are resolved to real paths and refused if they leave the project. Symlinks are never followed. Files over 1 MB and binary files are skipped. The importer reads only known instruction files (AGENTS.md, CLAUDE.md, ...) inside the project, never home-folder memory.

**What it sends:** nothing. There is no network code (tests enforce that `http`, `https`, `net`, `fetch` are absent). The only subprocess is `git`, run without a shell, to list changed files.

**What it stores:** `.bbmemory/rules.json` (the rules), `log.jsonl` (time, tool name, rule tags and the agent's own id for the tool call only: no commands, paths or contents) and `last-verify.json`. Log and state are git-ignored by default.

**Rules are data, never code.** Each rule is one of a fixed set of primitives with parameters. Every regex runs in an isolated context with a 250 ms time limit, so a malicious rulebook cannot hang the agent.

**Reports never print file contents.** Output checks name the file and line only, so a check cannot be used to read a secret.

**Tamper guard (prevention).** Through the hooks, an agent may add NEW rules but may not overwrite an existing rule, write inside any `.bbmemory/` folder (letter case, symlinks and path aliases are resolved), run `bbmemory remove/disable/replace/init`, change `.bbmemory/` with shell commands (globs such as `.bb*` included), edit `.claude/settings*.json` at all, or disable, remove or change installed Claude Code plugins while BBmemory is on.

**Tamper detection.** Prevention by pattern can never be perfect against an agent with full shell access. So BBmemory also records which rules were on when a session started; if any are gone or switched off when the agent tries to finish, it is sent back once to tell the human exactly what happened. Keep your agent's own permission settings tight as well.

**Git is run safely.** No shell, fixed arguments, and repo-config features that can launch programs (`core.fsmonitor`) are switched off.

**Failure mode.** If BBmemory itself errors, the hook lets the action through (fail-open) and prints a warning, so a bug never locks you out of your project.

**Starter pack** (`init --secrets`) blocks agents from reading `.env*` and private key files.

## Reporting a security problem

Please don't open a public issue. Use **Report a vulnerability** on the repository's Security tab (GitHub private reporting). I aim to reply within 7 days and to fix confirmed problems before saying anything in public. Thank you.
