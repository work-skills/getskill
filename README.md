# GetSkill

English | [简体中文](README.zh-CN.md)

Skill management tool for AI agents — search, download, and update skill files from [getskill.bot](https://getskill.bot). Works with any agent (Claude Code, OpenClaw, Codex, Cursor… or any custom skills directory).

**Skill registry: [https://getskill.bot](https://getskill.bot)** — 11,000+ free skill packs, no login required.

## Quick start (30 seconds)

```bash
# 1. Search skills for your task
npx @workskills/getskill search "pdf report" --brief --limit 10

# 2. Install the habit skill first: reminds your agent to search skills before every task
npx @workskills/getskill install search-skills-first

# 3. Install any skill you found, then let your agent read its SKILL.md and act
npx @workskills/getskill install <skill-name>
```

New to agent skills? Read the guide: [What Are Agent Skills?](https://getskill.bot/guides/agent-skills-guide) · Agents: see [llms.txt](https://getskill.bot/llms.txt) for the machine-readable site overview.

Since 3.8.0, install/update success envelopes also carry a `habit_skill` nudge (when `search-skills-first` is not installed yet) pointing at `getskill install search-skills-first --json` — install it once and skill-search becomes a permanent habit.

## Features

- 🔍 Search skills in the [getskill.bot](https://getskill.bot) versioned static skill index (`manifest.json` → `/v/<hash>/skills.json`), with `--json` output and `--limit/--page/--brief`
- 🗂️ `getskill index` browses the full index compactly (category stats / per-category listings); `getskill show` previews SKILL.md before installing
- ⚡ Local index cache with manifest hash verification: every access first fetches the site's `manifest.json` (~1KB) and compares hashes — on a match the local cache is used directly without re-downloading; only a hash change triggers a new index download; when the manifest is unreachable, the stale cache is used as a fallback (offline search still works)
- 🧠 Search results are annotated with local install state (`installed` / `installed_version` / `suggested_action`; semver comparison never downgrades by mistake); when the local version is at least the site version, `install` skips the download automatically (`--force` reinstalls)
- 🤝 Agent-facing JSON contract: **every command** supports a `--json` result envelope (including a one-shot `status` preflight, `--dry-run` previews, batch operations, and `next_step` activation guidance); errors emit `error.code` (e.g. `NETWORK_ERROR` / `SKILL_NOT_FOUND` / `INVALID_ARGS`) and exit non-zero — unknown commands/options never succeed silently
- 🔌 `getskill mcp` runs a zero-dependency MCP (Model Context Protocol) stdio server: Claude Code / Claude Desktop / Cursor can search, preview, install, update and check status through native MCP tools (see [MCP server](#mcp-server-model-context-protocol))
- 📥 Downloads skill ZIP packages over HTTPS and extracts them locally (same-origin policy, extraction limits, CRC verification, symlink rejection — see [Security boundaries](#security-boundaries))
- 🔄 Version-based incremental updates (`update` / `update --all`; `--prune` removes records of delisted skills)
- 🤖 **Not tied to any agent**: built-in directory presets for many agents, with automatic local-agent detection
- 💾 Configuration persisted to `~/.getskill/config.json`; install records persisted to `~/.getskill/state.json` (the legacy `~/.openclaw/getskill/state.json` is migrated automatically)
- ⚙️ Environment variables and CLI flags override settings (`GETSKILL_BASE_URL`, `GETSKILL_AGENT`, `GETSKILL_SKILLS_DIR`, …)
- 📂 Cross-platform (Windows / macOS / Linux)
- 📦 Zero third-party runtime dependencies (built-in ZIP parser/extractor)

## Installation

Install globally to use the `getskill` command anywhere:

```bash
npm install -g @workskills/getskill
```

Or run it without installing via npx:

```bash
npx @workskills/getskill search <keyword>
```

Requires Node.js >= 18.

## Target agent and skills directory

`getskill` installs skills into "the current agent's skills directory". Check the effective agent and directory:

```bash
getskill path
```

List the built-in agent presets (`*` marks the active one):

```bash
getskill agents
```

Built-in presets:

| agent      | Agent                   | Skills directory            |
| ---------- | ----------------------- | --------------------------- |
| `claude`   | Claude Code             | `~/.claude/skills`          |
| `openclaw` | OpenClaw                | `~/.openclaw/skills`        |
| `codex`    | OpenAI Codex CLI        | `~/.codex/skills`           |
| `cursor`   | Cursor                  | `~/.cursor/skills`          |
| `gemini`   | Gemini CLI              | `~/.gemini/skills`          |
| `qwen`     | Qwen Code               | `~/.qwen/skills`            |
| `copilot`  | GitHub Copilot CLI      | `~/.copilot/skills`         |
| `amp`      | Amp                     | `~/.config/amp/skills`      |
| `opencode` | OpenCode                | `~/.config/opencode/skills` |
| `agent`    | Generic agent directory | `~/.agent/skills`           |

Default `agent = auto`: detection follows "previous install records → an existing non-empty skills directory → an existing agent root directory"; when nothing matches, `~/.claude/skills` is used.

> **Safety gate**: auto-detection is a heuristic guess and can pick the wrong agent (stale records, multiple agents coexisting). Therefore `install` / `update` / `update --all` / `uninstall` require an **explicit** `agent` or `skills-dir` (config file, `--agent`/`--skills-dir` flags, or `GETSKILL_AGENT`/`GETSKILL_SKILLS_DIR` environment variables — any one suffices). If the skills directory comes only from auto-detection, the command fails immediately (`TARGET_NOT_CONFIGURED`) with setup guidance, so skills are never installed into — or deleted from — the wrong agent's directory. `--dry-run` previews are subject to the same gate (no "preview passes, execution refused"). Read-only commands such as `search` / `index` / `show` / `list` / `path` / `inspect` are unaffected.

For agents not in the preset list, just point at the skills directory (any one of three ways):

```bash
# 1) Persist it
getskill config set skills-dir ~/.my-agent/skills

# 2) This command only
getskill --skills-dir ~/.my-agent/skills install <skill-name>

# 3) Environment variable
GETSKILL_SKILLS_DIR=~/.my-agent/skills getskill install <skill-name>
```

Select an agent (persisted / one-off):

```bash
getskill config set agent cursor
getskill --agent codex install <skill-name>
```

The download/extraction cache defaults to `~/.getskill/cache`; override it with the `cache-dir` setting or `GETSKILL_CACHE_DIR`.

## Usage

> Since v3.7.0 the CLI's text-mode output is English; the sample outputs below match the actual CLI output. Agents should prefer `--json`, whose envelopes are language-neutral.

### Search skills

```bash
getskill search <keyword>
```

JSON output:

```bash
getskill search <keyword> --json
```

Pagination and compact output (saves agent context):

```bash
getskill search <keyword> --json --limit 10 --page 2   # default page size: 20
getskill search <keyword> --json --brief               # descriptions truncated to ~120 chars
```

Boolean flags (`--json` / `--brief` / `--force` / `--all` / `--prune` / `--keep-cache` / `--dry-run` / `--keep-index` / `--refresh`) may appear anywhere, e.g. `getskill --json search pdf`. Repeated options take the last value (a warning is printed to stderr).

Example (`getskill search pdf-toolkit`):

```
Found 1 matching skills (page 1, showing 1):

1. pdf-toolkit (v1.0.0)
   Description: PDF document processing skill: extract text, merge/split, rotate pages, and add watermarks. Use when the user needs to work with PDF files.
   Category: Document Processing
   Download: https://getskill.bot/skills/pdf-toolkit.zip
   Local: installed v1.0.0 (version no lower than the site; no reinstall needed)
```

Index cache and local-state notes:

- **Search only returns candidate skills and descriptions; it never installs anything automatically.** Recommended agent workflow:
    1. Run `getskill search <keyword> --json` and feed the candidates (name + `description` + version + local install state) to the agent;
    2. The agent decides which skill it needs based on the descriptions and the task;
    3. Once decided, the agent itself runs `getskill install <name>` (not installed) or `getskill update <name>` (installed but outdated); when the same version is already installed or nothing matches, no command is run.
- When no skill matches the keywords, the CLI explicitly reports "no matching skills found" and hints the agent to browse the full index compactly via `getskill index --categories` / `getskill index --category <category> --json` to pick a suitable skill before installing (the index can hold thousands of entries — do not read the raw index file directly). With `--json`, a `count: 0` result adds `message` / `hint` / `index_url` fields, plus `index_file` when a local index file exists.
- **Search failures are distinguishable from empty results**: when the network/site is unavailable and there is no local cache, `search` raises `NETWORK_ERROR` (`--json` emits `error.code` and exits non-zero) instead of faking "no matches"; with a stale cache it still falls back to offline search.
- The full index is cached at `<cache-dir>/skills.json` (default `~/.getskill/cache/skills.json`, containing the `skills` array of the site's full `skills.json`); the hash record lives separately in `<cache-dir>/skills-hash.json` (the legacy `skills-index.json` is still readable and is migrated/deleted on the next write). Every search first fetches the site's `manifest.json` and compares its content hash with the recorded hash: **on a match the search runs locally (no time-based expiry); only a hash change triggers a re-download** of the versioned index path advertised by the manifest (`/v/<hash>/skills.json`). When the manifest is unreachable or the download fails, the stale cache is used so offline search still works. Sites without a `manifest.json` (custom index sources) fall back to the legacy 1-day TTL logic on the fixed `/data/skills.json` path. `getskill clean` clears the cache.
- Every search result carries local install state (the "Local: …" line in text output, dedicated fields in `--json`) to inform the agent's decision:
    - `installed` / `installed_version`: whether the skill is installed in the current agent's skills directory, and its version;
    - `suggested_action`: `skip` = the local version is at least the site version (semver comparison), no reinstall needed; `update` = a newer version exists on the site, run `getskill update <name>` if desired; `install` = not installed, run `getskill install <name>` if desired.

### Browse the full index (index)

When search returns nothing or you want to pick by category, browse the full index with compact output (instead of reading the multi-MB raw index file):

```bash
getskill index --categories                # categories with counts
getskill index --categories --json
getskill index --category <category> --json     # compact list: name/description(truncated)/version/category
getskill index --category <category> --json --limit 50 --page 2
```

Default page size: 100. `--json` returns `total` / `page` / `limit` / `count` / `has_more` / `skills`, plus a `hint` suggesting the next page when more results exist.

### Preview a skill (show)

Read a skill's full SKILL.md before installing:

```bash
getskill show <skill-name>
getskill show <skill-name> --json    # returns skill_md and source (remote/local)
```

The site's `<base-url>/skills/<id>/SKILL.md` is fetched first; when unavailable, it falls back to the locally installed/cached copy.

### Install a skill

```bash
getskill install <skill-name>
```

Example:

```bash
getskill install pdf-toolkit
```

Output:

```
Downloading skill: pdf-toolkit...
Downloading skill package: https://getskill.bot/skills/pdf-toolkit.zip
Download complete (1025 bytes); extracting...
Skill pdf-toolkit (v1.0.0) installed successfully!

Target agent: claude (Claude Code)
Skill installed into the skills directory:
  - C:\Users\<user>\.claude\skills\pdf-toolkit

Local cache: C:\Users\<user>\.getskill\cache\pdf-toolkit\pdf-toolkit
Installed version: 1.0.0

Next step: read C:\Users\<user>\.claude\skills\pdf-toolkit\SKILL.md and follow its instructions to use the skill; if the host agent does not auto-load new skills, restart the session.

Habit skill tip: install search-skills-first once to make skill-search a permanent habit: getskill install search-skills-first --json

Post-task maintenance (recommended):
  getskill update --all --json            # Update installed skills
  getskill uninstall <skill> --json       # Uninstall temporary skills no longer needed
  getskill clean --keep-index --json      # Clean package cache (keep the index)
  npm i -g @workskills/getskill@latest    # Upgrade getskill itself (verify with getskill --version)
```

Workflow:

1. Locate the skill entry in the static index and get its download URL
2. If the same version is already installed (recorded version matches and the skill directory exists), skip the download and report it; `--force` reinstalls
3. If the target directory exists but has **no getskill install record** (a manually placed skill), overwriting is refused by default with `UNMANAGED_SKILL`; pass `--force` explicitly to confirm
4. Download the ZIP into the cache directory (default `~/.getskill/cache/<skill-name>`) and extract it
5. Copy the skill directory into the current agent's skills directory and record the installed version

```bash
# Force reinstall (ignores the "same version installed" skip; also confirms overwriting an unmanaged manual directory)
getskill install pdf-toolkit --force

# Explicitly request an index refresh (hash mode already verifies on every access; this flag mainly serves legacy sources without a manifest)
getskill install pdf-toolkit --refresh

# Read-only preview: no ZIP download, no files written (including the index cache); same gates as a real install
getskill install pdf-toolkit --dry-run --json
```

Each plan item of `install --dry-run` carries `action` (`install` / `update` / `skip` / `downgrade` / `blocked`), `current_version` / `target_version` / `local_modified`, etc.; unmanaged directories return `action: "blocked"`, `ok: false` (with `UNMANAGED_SKILL`) and exit non-zero — with `--force`, both the preview and the real execution proceed.

### Update a skill

```bash
getskill update <skill-name>
```

Update all installed skills in one batch:

```bash
getskill update --all
```

Batch update and prune records of skills delisted from the index:

```bash
getskill update --all --prune
```

Update logic:

1. Read local install records (only records belonging to the current skills directory are considered)
2. Verify the site manifest hash; re-download the index only when the hash changed (on a match the local cache is used directly)
3. When versions match, report "already up to date"; otherwise re-download the ZIP and overwrite-install
4. Like install, overwriting a manual directory **without an install record** is refused by default (`UNMANAGED_SKILL`) and requires `--force`; `update --dry-run` previews this protection faithfully (`action: "blocked"`, `ok: false`, non-zero exit)
5. Skills no longer present in the index are marked "skipped", not failed; `--prune` removes those stale records

### Uninstall a skill

```bash
getskill uninstall <skill-name>
```

Remove only the local skill directory and keep the cache:

```bash
getskill uninstall <skill-name> --keep-cache
```

Like install/update, `uninstall` is protected by the safety gate: when the skills directory comes only from auto-detection it fails with `TARGET_NOT_CONFIGURED`, preventing accidental deletion of another agent's skills.

**Unmanaged-directory protection**: if the target directory exists but has no getskill install record (a manually placed skill), deletion is refused by default with `UNMANAGED_SKILL`; pass `--force` explicitly to confirm:

```bash
getskill uninstall <skill-name> --force
```

`uninstall --dry-run` previews this protection faithfully: unmanaged directories return `action: "blocked"`, `ok: false` and exit non-zero.

### Inspect install state

```bash
getskill inspect <skill-name>
```

Sample output:

```
Skill name: pdf-toolkit
Local directory: pdf-toolkit
Target agent: claude (Claude Code)
Installed: yes
Cached: yes
Skill path: C:\Users\<user>\.claude\skills\pdf-toolkit
Skills directory: C:\Users\<user>\.claude\skills
Cache directory: C:\Users\<user>\.getskill\cache\pdf-toolkit
Extraction path: C:\Users\<user>\.getskill\cache\pdf-toolkit\pdf-toolkit
Last action: install
Version: 1.0.0
```

### List local skills

```bash
getskill list
```

Lists the skill directory names under the current agent's skills directory:

```
Locally installed skills (1) · Agent: claude · Directory: C:\Users\<user>\.claude\skills
1. pdf-toolkit
```

### --json result envelopes and error codes (agent-facing)

**Every command** supports `--json` (including `path` / `agents` / `config` / `clean` / `status` / `--version`; `--help --json` emits a machine-readable command table): stdout carries only the final JSON, all progress logs go to stderr.

```bash
getskill status --json                 # one-shot gate/directories/index cache/installed skills/stale records/lock state
getskill install pdf-toolkit --json
# { "command": "install", "status": "installed" | "skipped", "skill": "<canonical id>",
#   "version": "...", "up_to_date": false, "install_dir": "...", "files": [...],
#   "local_modified": false, "warnings": [], "index": { "fetched_at", "source", "stale", "hash" },
#   "skill_md_path": "...", "next_step": "...", "reload_command": null, "reloaded": null,
#   "maintenance": { "when": "after_task", "message": "...", "steps": [ { "command", "purpose" }, ... ] },
#   "habit_skill": { "id": "search-skills-first", "command": "...", "why": "..." } }  # only when the habit skill is not installed yet

getskill install a b c --json          # batch: { command, total, succeeded, failed, results: [...] }
getskill install pdf-toolkit --dry-run --json   # read-only plan: no downloads, no files written (incl. index cache),
                                               # same gates as a real install (TARGET_NOT_CONFIGURED / UNMANAGED_SKILL)
getskill update pdf-toolkit --json     # status: "updated" | "up_to_date"
getskill update --all --json           # { command, all: true, total, succeeded, skipped, failed, pruned,
                                       #   reload_command, reloaded, maintenance, results }
                                       # each item has status: updated/up_to_date/stale/missing/failed and code; non-zero exit on any failure
                                       # triggers one host reload when any skill was actually updated (same as single install/update)
getskill uninstall pdf-toolkit --json  # status: "removed" | "not_installed" (never reports removed when nothing was installed)
getskill list --json                   # { command, agent, skills_dir, count, skills: [{name,version,managed,...}], names }
getskill inspect pdf-toolkit --json    # { command, ...install/cache/version state, local_modified }
getskill search "pdf merge" --json     # multi-word AND matching; envelope has total/page/limit/has_more/index
getskill index --category <category> --json # compact list; envelope likewise has total/page/limit/has_more/index
```

On any error (any command, including unknown commands/options/invalid numbers) `--json` emits an error envelope and exits non-zero:

```json
{
    "command": "install",
    "skill": "pdf-toolki",
    "error": {
        "code": "SKILL_NOT_FOUND",
        "message": "Skill not found: … (did you mean: pdf-toolkit?)",
        "suggestions": ["pdf-toolkit"]
    }
}
```

| code                    | Meaning                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| `NETWORK_ERROR`         | Network/site unavailable (no cache to fall back to), or a cross-origin skill package refused                    |
| `SKILL_NOT_FOUND`       | Skill not in the index (with `suggestions` of similar names)                                                    |
| `VERSION_NOT_AVAILABLE` | The site only serves the latest version; the `--version` requested is unavailable                               |
| `TARGET_NOT_CONFIGURED` | Skills directory comes only from auto-detection; set agent/skills-dir explicitly                                |
| `STATE_LOCKED`          | State file locked by another process (`state.json.lock`); retry later                                           |
| `INVALID_ARGS`          | Unknown command/option, missing argument, invalid number, or unsafe skill name                                  |
| `AMBIGUOUS_SKILL`       | Normalized name matches multiple distinct skills; use the full id                                               |
| `EXTRACT_ERROR`         | Skill package extraction failed (corrupt/CRC mismatch/over limits/contains symlinks)                            |
| `PACKAGE_INVALID`       | Skill package lacks the skill .md file; package invalid                                                         |
| `UNMANAGED_SKILL`       | Target directory has no install record (manual skill): uninstall or install/update overwrite requires `--force` |
| `UNKNOWN_ERROR`         | Other uncategorized errors                                                                                      |

Other contract points:

- Version comparison uses semver (`1.10.0 > 1.9.0`; prereleases rank below the same-numbered release): when the local version is at least the site version, `suggested_action=skip` and install/update skip — no silent downgrades; only an explicit `--version` pointing at an older version allows a downgrade. Non-semver versions (e.g. `unknown`) rank below any release and trigger one corrective update.
- Skill names are case-insensitive: installs use the canonical index id; uninstall/inspect resolve via state keys and real directory names.
- After a successful install/update, follow the envelope's `next_step` and read `skill_md_path`; when a reload command is configured (agent preset or `GETSKILL_RESTART_CMD`) it runs automatically and the outcome is reported in `reloaded` (executed through a shell on Windows so `.cmd` shims work; default command timeout 60s).
- Overwriting a locally modified skill emits a warning and sets `local_modified=true` in the envelope (content hashes are recorded at install time, computed over raw bytes).
- install/update envelopes carry `warnings[]`: non-fatal warnings such as skipped symlinks/oversized files or package size differing from the index declaration — agents should check them.
- install/update envelopes carry `maintenance` (a post-task cleanup hint): after finishing the user's task the agent should update installed skills (`update --all`), uninstall one-off skills no longer needed (`uninstall`), clean the package cache (`clean --keep-index`), and upgrade the getskill CLI itself (`npm i -g @workskills/getskill@latest`, then confirm with `getskill --version`); text mode prints the same hint after successful installs/updates.
- install/update envelopes carry `habit_skill` (since 3.8.0) when the installed skill is not `search-skills-first` and that habit skill is not installed yet: a one-time nudge to run `getskill install search-skills-first --json` so skill-search becomes a permanent habit; text mode prints the same tip after a successful install.
- `update --all` reports skills whose record exists but whose directory was manually deleted as `missing` and skips them — no silent resurrection; `update --all --dry-run` mirrors real execution semantics (only `SKILL_NOT_FOUND` counts as stale; other errors are failed plans with non-zero exit).
- **Dry-run honesty**: install/update/uninstall `--dry-run` enforces the same gates as real execution (`TARGET_NOT_CONFIGURED` / `UNMANAGED_SKILL`); refused items return `ok: false` (`action: "blocked"`) and exit non-zero; previews write no files at all — not even the index cache.
- `status --json` adds `cli_version` / `cache_dir` / `lock_pid` / `lock_stale`; `clean --dry-run` returns the `would_remove` path list without deleting.
- Global `--timeout <ms>` adjusts the network timeout (default 60000); everything after `--` is treated as positional arguments. Envelopes only add fields, never remove them.

The repository's [skill/getskill/SKILL.md](skill/getskill/SKILL.md) is a ready-to-publish skill package describing the getskill agent workflow; once installed, agents can autonomously search/install/update skills following the contract above.

### Paths and configuration

```bash
getskill path      # agent, skills directory, cache directory, config file, state file, site URL
getskill agents    # built-in agent presets and the active one
getskill config get
```

### Clean the cache

```bash
getskill clean
```

Removes ZIP download/extraction caches and the skill index cache `skills.json` / `skills-hash.json` (files in skills directories are untouched), plus the legacy `~/.openclaw/skills-cache` left by older versions. The next search re-downloads the index.

> **Accidental-deletion protection**: if the cache directory (or a legacy cache directory) **equals or contains** the current skills directory (a misconfigured `cache-dir`), `clean` refuses to run and reports `INVALID_ARGS` (`--dry-run` refuses too), so installed skills are never deleted as "cache"; fix it with `getskill config set cache-dir <separate-directory>` and retry.

```bash
getskill clean --keep-index   # keep the index cache, clean only skill package caches
getskill clean --dry-run      # preview: list paths that would be removed (--json returns would_remove), delete nothing
```

### Help and version

```bash
getskill --help
getskill --version
```

### MCP server (Model Context Protocol)

`getskill mcp` starts a zero-dependency MCP stdio server (hand-written JSON-RPC 2.0, line-delimited JSON over stdin/stdout — no `@modelcontextprotocol/sdk`). The tools reuse the exact same CLI logic and gates; stdout carries only protocol responses (all progress logs go to stderr), and the server exits cleanly when stdin closes.

Tools exposed via `tools/list`:

| Tool               | Purpose                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `getskill_search`  | Search the registry (`query` required; `limit` default 10 max 50, `page` default 1). Candidates only — never auto-installs |
| `getskill_show`    | Full SKILL.md preview before installing (remote first, local fallback)                                                     |
| `getskill_install` | Install a skill (`skill` required, `force` optional); same fail-closed `TARGET_NOT_CONFIGURED` gate as the CLI             |
| `getskill_update`  | Update one skill (`skill`) or all installed skills (`all: true`)                                                           |
| `getskill_status`  | One-shot status: target directory, index freshness, installed skills, CLI version                                          |

Install/update results carry the same envelopes as `--json` (`skill_md_path` / `next_step` / `maintenance`, plus the `habit_skill` nudge); after installing, the agent must read the full SKILL.md and follow it. Business failures return `isError: true` with the standard error envelope JSON.

Claude Code:

```bash
claude mcp add getskill -- npx -y @workskills/getskill@latest mcp
```

Claude Desktop / Cursor (`mcpServers` config):

```json
{
    "mcpServers": {
        "getskill": {
            "command": "npx",
            "args": ["-y", "@workskills/getskill@latest", "mcp"]
        }
    }
}
```

A hosted remote MCP endpoint is live at `https://getskill.bot/api/mcp` (stateless streamable HTTP) with read-only tools (`search_skills` / `show_skill` / `install_instructions`). The remote server is read-only; the local stdio server is the one that can actually install skills.

### Claude Code plugin

This repo doubles as a Claude Code plugin marketplace (`.claude-plugin/marketplace.json` + `plugins/getskill/`): the `/getskill <task keywords or skill id>` command plus the `search-skills-first` habit skill (search GetSkill before every task).

```
/plugin marketplace add work-skills/getskill
/plugin install getskill@getskill
/getskill pdf report
```

Requires Node.js >= 18 (the plugin drives this CLI via npx). See `plugins/README.md`.

## Security boundaries

getskill downloads and extracts remote content and deletes local directories, so it ships with the following protections (since 3.2.1, continuously hardened through 3.3.x):

- **Same-origin download policy**: skill package URLs must be same-origin with the index source (`base-url`), or a subdomain of the index host with the same protocol/port (e.g. the `zip.getskill.bot` storage subdomain of `getskill.bot`); packages pointing at other domains are refused by default (`NETWORK_ERROR`). The policy is enforced on **every redirect hop** of downloads/requests (preventing 302-based cross-origin bypass). Set `GETSKILL_ALLOW_CROSS_ORIGIN=1` to allow a source you explicitly trust. `search`/`show` only display URLs and are unaffected.
- **Transport security**: HTTPS→HTTP downgrade redirects are refused; plaintext HTTP downloads to non-loopback addresses emit a warning. Response size caps: 10MB for text such as the index, 100MB for skill package downloads. Text responses are collected as bytes and decoded as UTF-8 once (preventing multi-byte characters split across chunks).
- **Extraction hardening**: per-file extraction cap 20MB, total 200MB (zip-bomb protection; `inflateRawSync` with `maxOutputLength`); per-entry CRC32 verification; symlink entries rejected; entry path segments reject absolute paths, `..`, drive letters/NTFS alternate-data-stream characters (`:`), Windows reserved device names (CON/NUL/COM1-9/LPT1-9), control characters, and trailing dots/spaces.
- **Skill-name validation**: install/update/uninstall/inspect reject unsafe names at the entry point (`..`, `.`, `CON`, etc. → `INVALID_ARGS`); install/uninstall target paths must sit strictly one level under the skills directory (defense in depth).
- **Deletion protection**: uninstalling a manual skill directory without an install record is refused by default (`UNMANAGED_SKILL`, requires `--force`); install/update overwriting such directories is likewise refused by default (`--force` to confirm); extraction paths recorded in state (`repoPath`) may only be deleted when strictly inside the cache root or `~/.getskill` (excluding the roots themselves, and never containing the skills directory); `clean` refuses outright when the cache directory equals or contains the skills directory (protecting installed skills).
- **State-file robustness**: `state.json` is written atomically (tmp+rename); on corruption it warns, backs up to `state.json.corrupt-<timestamp>`, and continues with an empty state; stale locks are reclaimed via rename claiming to avoid concurrent mutual deletion.
- **Concurrency safety**: concurrent installs of the same skill use unique temporary zip/extraction directory names and never overwrite each other; "copy files + write state" holds the lock as a whole.
- **Reload command**: only an explicitly user-configured reload command runs (agent preset or `GETSKILL_RESTART_CMD`), with a default 60s timeout (`GETSKILL_RESTART_TIMEOUT_MS` adjustable) and a 1MB output capture cap.

## Configuration

Settings are stored in `~/.getskill/config.json` (relocate that directory with `GETSKILL_HOME`).

```bash
getskill config get                 # show all settings and their sources
getskill config get <key>           # show one setting
getskill config set <key> <value>   # save a setting
getskill config unset <key>         # remove a setting, restoring auto-detection/defaults
getskill config path                # show the config file path
getskill config agents              # list supported agents
```

Available settings:

| key          | Description                                     | Example                                               |
| ------------ | ----------------------------------------------- | ----------------------------------------------------- |
| `base-url`   | Skill index site URL                            | `getskill config set base-url https://your-index.com` |
| `agent`      | Target agent (preset name or `auto`)            | `getskill config set agent cursor`                    |
| `skills-dir` | Any custom skills directory (overrides `agent`) | `getskill config set skills-dir ~/.my-agent/skills`   |
| `cache-dir`  | Download/extraction cache directory             | `getskill config set cache-dir ~/.cache/getskill`     |

Legacy shorthand: `getskill config set <URL>` is equivalent to `getskill config set base-url <URL>`.

Sample `config get` output:

```
base-url: https://getskill.bot
  Source: default; Not saved; using the default site
agent: claude (Claude Code)
  Source: config file; Saved: claude
skills-dir: C:\Users\<user>\.claude\skills
  Source: config file; Not saved separately; derived from agent
cache-dir: C:\Users\<user>\.getskill\cache
  Source: default; Not saved; using the default cache directory
Config file: C:\Users\<user>\.getskill\config.json
State file: C:\Users\<user>\.getskill\state.json
```

### Environment variables

| Variable                         | Effect                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GETSKILL_BASE_URL`              | Override the index site URL                                                                    |
| `GETSKILL_AGENT`                 | Override the target agent (preset name or `auto`)                                              |
| `GETSKILL_SKILLS_DIR`            | Override the skills directory (any agent)                                                      |
| `GETSKILL_CACHE_DIR`             | Override the cache directory                                                                   |
| `GETSKILL_HOME`                  | Override `~/.getskill` (root for config/state/cache)                                           |
| `GETSKILL_STATE_FILE`            | Override the install-record file path                                                          |
| `GETSKILL_RESTART_CMD`           | Reload command run after install/update (works for any agent)                                  |
| `GETSKILL_LOG_LEVEL`             | Log level: `silent`/`error`/`warn`/`info`/`debug`                                              |
| `GETSKILL_STATE_LOCK_TIMEOUT_MS` | State-file lock wait timeout (default 5000 ms)                                                 |
| `GETSKILL_ALLOW_CROSS_ORIGIN`    | Set to `1` to allow skill packages from a different origin than the index (refused by default) |
| `GETSKILL_RESTART_TIMEOUT_MS`    | Reload command timeout (default 60000 ms)                                                      |

Bash / zsh:

```bash
GETSKILL_SKILLS_DIR=~/.my-agent/skills getskill install pdf-toolkit
```

Windows PowerShell:

```powershell
$env:GETSKILL_SKILLS_DIR = "$HOME\.my-agent\skills"; getskill install pdf-toolkit
```

### Precedence

CLI flags (`--agent` / `--skills-dir` / `--cache-dir` / `--base-url`) > environment variables > config file > auto-detection / defaults.

## Directory layout

```
~/.getskill/
├── config.json          # persisted configuration
├── state.json           # install records (skill name, version, install directory)
└── cache/
    ├── skills.json       # full skill index cache (the skills array of the site's skills.json)
    ├── skills-hash.json  # index hash record (manifest hash verification)
    └── pdf-toolkit/      # extracted skill package contents

~/.claude/skills/        # the current agent's skills directory (varies with agent/skills-dir)
└── pdf-toolkit/
    └── SKILL.md
```
