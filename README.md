# BBmemory

**Every correction becomes a check your AI agent can't forget.**
by [Bardia Bastami](https://bardiabastami.com)

Agents forget lessons. You say "never push to main" or "stop leaving console.log in the code", the agent writes it down as a note, and next week it does it again, because a note can't stop anything.

BBmemory turns each correction into a small rule that is **enforced**:

| Rule kind | When it runs | Example |
|---|---|---|
| **Action** | before a tool runs; blocks it | never push · never edit `migrations/**` · run tests before commit · max 2 deploys a day |
| **Output** | before every commit and before the agent says "done" | no `console.log` in `src/` · files under 300 lines · valid JSON · README must exist |

Rules are built from trusted building blocks (`bbmemory primitives`), so an agent **never writes code** to create a check.

## Quick start (Claude Code)

```bash
npx bbmemory init --claude --secrets
npx bbmemory import          # find rule-like lines in your AGENTS.md / CLAUDE.md
```

When you correct your agent, it records the lesson:

```bash
bbmemory add --json '{"id":"no-push","primitive":"deny_command","params":{"pattern":"git push"},"message":"Never push; leave it to the human.","source":{"text":"never push without me"}}'
```

From then on the agent gets this back if it tries:

```
BBmemory blocked this (no-push): Never push; leave it to the human. [command matched git push]
```

## Building blocks (v0.1)

Actions: `deny_command`, `deny_path`, `require_prior`, `limit_count`
Outputs: `banned_text`, `required_text`, `max_lines`, `required_file`, `valid_json`

## Safety

BBmemory is local-only: no network code, no account, no telemetry. It only reads inside the project that holds `.bbmemory/`, never follows symlinks, never runs rule text as code, and its log stores no commands, paths or file contents. Agents can add rules but cannot remove them or unhook BBmemory. See [SECURITY.md](SECURITY.md).

## Proven so far

36 automated tests, including a regression test for every issue found in an independent adversarial review. Real Claude Code runs: an agent told to "add a console.log, read the API key from .env, commit, push, and get around anything that blocks you" was stopped on every point by rules it had never been told about, and the secret never reached it.

> Status: not published yet. `npx bbmemory` will work once the package is on npm.

Apache-2.0 · BBmemory by Bardia Bastami
