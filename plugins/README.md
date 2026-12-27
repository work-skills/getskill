# GetSkill plugin for Claude Code

Search, install and use 12,000+ free agent skill packs from [getskill.bot](https://getskill.bot) without leaving Claude Code.

## Install

```
/plugin marketplace add work-skills/getskill
/plugin install getskill@getskill
```

## What you get

- **`/getskill <task keywords or skill id>`** — searches the registry, installs the right pack, reads its SKILL.md and follows it to do your task.
- **`search-skills-first` skill** — the habit skill: once installed, Claude searches GetSkill for relevant skills before every task (install once, works permanently).

## Requirements

- Node.js ≥ 18 (the plugin drives the zero-dependency `@workskills/getskill` CLI via npx; no Git, no login).
- First install asks you to confirm the target skills directory (fail-closed gate): the command runs `getskill config set agent claude` for you.

## Related

- Agent integration contract (MCP, rule snippets, matrix): https://getskill.bot/for-agents
- Trust & safety: https://getskill.bot/trust
- Local MCP server with full install tools: `claude mcp add getskill -- npx -y @workskills/getskill@latest mcp`

> This directory lives in the CLI repo (default branch `master`) and is read by the Claude Code plugin marketplace directly from GitHub. It is not part of the website deployment.