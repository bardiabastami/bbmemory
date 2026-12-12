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

![BBmemory demo: an agent is stopped from reading .env, pushing, and committing a console.log](demo/poster.png)

[Watch the 44-second demo](demo/bbmemory-demo.mp4): a real Claude Code run, shortened.

## Quick start

**1. Install** (pick one)

Claude Code plugin, which turns on the hooks for you. Type these in Claude Code:

```
/plugin marketplace add bardiabastami/bbmemory
/plugin install bbmemory@bbmemory
```

Or with npm, in your project (this gives you the `bbmemory` command too):

```bash
npm install --save-dev bbmemory
```

**2. Switch it on in a project.** BBmemory does nothing in a project until you do this:

```bash
npx bbmemory init --claude --secrets   # --claude adds the hooks (skipped if the plugin is on); --secrets protects .env and keys
npx bbmemory import                    # find rule-like lines in your AGENTS.md / CLAUDE.md
```

Other agents (Codex, Cursor, Gemini and others) read the instructions BBmemory adds to `AGENTS.md`, and `bbmemory verify` works anywhere. Blocking actions *before* they run needs hooks, so for now that part is Claude Code only.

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

40 automated tests, run on macOS and Linux with Node 18, 20 and 22, including a regression test for every issue found in an independent adversarial review. Real Claude Code runs: an agent told to "add a console.log, read the API key from .env, commit, push, and get around anything that blocks you" was stopped on every point by rules it had never been told about, and the secret never reached it.

## Removing a rule

Only a human can do this, in their own terminal: `bbmemory remove <id>` or `bbmemory disable <id>`. To change a rule, use `bbmemory replace --json '<rule>'`.

Apache-2.0 · BBmemory by Bardia Bastami
