# Changelog

All notable changes to this project will be documented in this file.

## [3.8.0] - 2026-12-27

### Added

- **MCP stdio server (`getskill mcp`)**: zero-dependency, hand-written Model Context Protocol server (JSON-RPC 2.0, line-delimited JSON over stdin/stdout; no `@modelcontextprotocol/sdk`). Exposes five tools — `getskill_search` (candidates only, never auto-installs), `getskill_show` (full SKILL.md, remote first with local fallback), `getskill_install`, `getskill_update` (single or `all: true`), `getskill_status` — all reusing the exact CLI logic and gates, including the fail-closed `TARGET_NOT_CONFIGURED` install gate. stdout carries only protocol responses (progress logs redirected to stderr); business failures return `isError: true` with the standard error envelope; clean exit on stdin close. Supports protocol versions `2025-06-18` / `2025-03-26` / `2024-11-05` (echoed back, otherwise defaults to `2025-06-18`). Both READMEs document Claude Code / Claude Desktop / Cursor setup and the read-only hosted endpoint `https://getskill.bot/api/mcp`
- **`habit_skill` nudge in install/update success envelopes**: when the installed/updated skill is not `search-skills-first` and that habit skill is not installed yet, envelopes gain `habit_skill: { id, command, why }` suggesting `getskill install search-skills-first --json` so skill-search becomes a permanent habit; text mode prints the same tip after a successful install. Purely additive — no existing field semantics changed

## [3.7.4] - 2026-12-26

### Changed

- **Registry promotion metadata**: npm `homepage` now points to https://getskill.bot (the registry itself); keywords expanded (`claude-skills`, `skill-registry`, `skill-store`, `gemini-cli`, `copilot-cli`, `qwen-code`, `opencode`, `markdown`) for discoverability
- Both READMEs gain a "Quick start (30 seconds)" section (search → install `search-skills-first` habit skill → install any skill) and links to the new agent-skills guide (en/zh) and the site's `llms.txt`

## [3.7.3] - 2026-12-07

### Added

- **CLI User-Agent on all HTTP requests**: index/manifest fetches and skill ZIP downloads now send `getskill-cli/<version> (+https://getskill.bot)` (previously no User-Agent was set). getskill.bot's download statistics use this to attribute installs to the `cli` channel, distinct from browser (`web`) and agent/script (`agent`) downloads; counting rules are unchanged (one count per IP × skill × UTC day, download behavior unaffected)

## [3.7.2] - 2026-12-05

### Changed

- **Index URL display follows the site's versioned layout**: getskill.bot no longer serves `/data/skills.json` (the path now returns the SPA fallback HTML); the CLI already downloads the index from the versioned path advertised by `manifest.json` (`/v/<hash>/skills.json`), and now the help footer, empty-search text guidance (`Online index:`) and the `search --json` `index_url` field show that actual resolved URL instead of the stale fixed path (`getResolvedSkillsIndexUrl`; the legacy `/data/skills.json` remains only as the fallback for old custom sources without a manifest)
- Docs aligned with the new layout: both READMEs, EXAMPLES, architecture doc, and the meta-skill `SKILL.md` describe the index as `manifest.json` → `/v/<hash>/skills.json`

### Fixed

- **HTML index responses are rejected**: `downloadSkillsIndex` now refuses SPA fallback / error-page HTML bodies with a clear error (same guard as `fetchSkillMarkdown`) instead of failing with a confusing JSON parse error when an index path no longer exists on the site

### Tests

- New unit tests: resolved versioned index URL exposure, HTML (SPA fallback) index rejection (146 unit tests total)

## [3.7.1] - 2026-12-05

### Changed

- **Registry domain migration**: the default skill registry moved from `getskill.work` to `getskill.bot` — `DEFAULT_BASE_URL` is now `https://getskill.bot`; search, index browsing, skill preview, and ZIP downloads all use the new domain (same static hosting layout: `manifest.json` / `/v/<hash>/skills.json` / `/skills/<id>.zip`)
- Docs updated to the new domain: both READMEs, EXAMPLES, architecture doc, and the meta-skill `SKILL.md`; CLI help header now shows `getskill.bot`
- Users who previously saved a custom `base-url` pointing at the old domain can switch with `getskill config set base-url https://getskill.bot` (or `config unset base-url` to fall back to the new default)
- Package author metadata and LICENSE copyright updated from `workskills.store` to `getskill.bot` (the npm package name `@workskills/getskill` is unchanged)

### Fixed

- **Download origin policy trusts index subdomains**: `getskill.bot` serves skill ZIPs via a redirect to its storage subdomain `zip.getskill.bot`, which the strict same-origin policy (H6/H7) refused; package URLs and every redirect hop now also accept subdomains of the index host when protocol and port match (dot-boundary suffix check rejects lookalike hosts such as `evilgetskill.bot`; HTTPS→HTTP downgrade and other cross-origin targets are still refused, `GETSKILL_ALLOW_CROSS_ORIGIN=1` opt-out unchanged)

## [3.7.0] - 2026-11-24

### Changed

- **English CLI text output**: all text-mode output is now English — help, search/install/update/uninstall/inspect/list/status/path/agents/config/clean results, progress logs, warnings, hints, dry-run plans, and the post-task maintenance hint; error messages are English in both text mode and `--json` envelopes (error codes and envelope field names are unchanged)
- `--help --json` command table (`usage` / `description` / `exit_codes` / `json_contract`) is now English
- JSON envelope message fields are now English: `next_step`, `maintenance.message` / `steps[].purpose` (step placeholder `<技能名称>` → `<skill>`), search/index `message` / `hint`, `update --all` skip reasons; the `index` fallback category label changed from `未分类` to `uncategorized`
- Docs aligned with the actual output: README sample outputs match the CLI verbatim in both languages (the "samples are translated" note is removed), EXAMPLES output blocks show the real English output, and the meta-skill notes the English text mode

### Tests

- Unit-test assertions and smoke checks updated to the English messages (142 unit tests, 63 live smoke checks, all passing)

## [3.6.2] - 2026-11-24

### Changed

- **English README fully translated**: all sample outputs (search / install / inspect / list / error envelope / `config get`) are now in English; a note clarifies that the CLI's text mode currently prints these messages in Chinese and that `--json` envelopes are language-neutral

## [3.6.1] - 2026-11-24

### Changed

- **README translated to English**: `README.md` is now the English documentation; the original Chinese version is preserved as `README.zh-CN.md` (both shipped in the npm package and cross-linked via a language switcher)
- [getskill.work](https://getskill.work) references in both READMEs are now hyperlinks, with the registry URL highlighted at the top

## [3.6.0] - 2026-11-23

### Added

- **Post-task maintenance hint**: install/update envelopes (single and batch) now carry `maintenance` (`{ when: 'after_task', message, steps: [{ command, purpose }] }`) reminding the agent to run skill cleanup and CLI self-upgrade after finishing the user's task: `update --all`, `uninstall` one-off skills, `clean --keep-index`, and `npm i -g @workskills/getskill@latest` (verify with `getskill --version`); text mode prints the same hint after successful installs/updates
- Meta-skill `SKILL.md` gains a "任务完成后：收尾维护" section documenting the post-task workflow
- **`update --all` activation + maintenance signals**: the envelope now carries `reload_command` / `reloaded` / `maintenance` (previously only single install/update had them), and the reload hook (`restartAgentGateway`) is invoked once when any skill was actually updated — batch updates now load into the host agent just like single installs; text mode prints the reload result and the maintenance hint
- **`index` list pagination parity**: list-mode envelopes now include `has_more` (symmetric with `search`, as the docs already claimed)
- **`status` exposes `cache_dir`** (JSON and text) so agents can locate the cache for the post-task `clean` step without a separate `path` call

### Fixed

- **`uninstall --dry-run` target gate**: dry-run uninstall now enforces `TARGET_NOT_CONFIGURED` exactly like real uninstall and install/update dry-runs (previously a dry-run could "pass" while real execution was refused)
- **`config get <unknown-key>` error code**: text mode threw a plain error (`UNKNOWN_ERROR`); it now throws `GetSkillError('INVALID_ARGS')`, consistent with the JSON path

### Changed

- **Fewer redundant index probes**: pre-resolved index entries are passed through install/update (`DownloadOptions.entry`) and `show` (`fetchSkillMarkdown(skillName, entry)`); `update --all` reuses the index it already fetched for every skill, and `update --all --dry-run` fetches the index once and plans offline via the new pure `matchSkillIndexEntry` helper. A fresh install/show now performs 1 manifest probe instead of 2; `update --all` performs 1 instead of N+1
- `--help --json`: `update` usage lists `--force`; `json_contract` documents the `maintenance` hint and `search`/`index` pagination parity

### Tests

- New contract tests: `index` `has_more` pagination, `update --all` reload/maintenance envelope, `uninstall --dry-run` target gate, `config get` unknown key `INVALID_ARGS` in both modes, single-manifest-probe install assertion (142 unit tests total); live smoke extended to 63 checks (index `has_more`, `update --all` signals, `status.cache_dir`, uninstall dry-run gate, text-mode config error)

## [3.5.0] - 2026-11-23

### Changed

- **Index cache file renamed to `skills.json`**: the local full-index cache is now `<cache-dir>/skills.json` (it always contained the full remote `skills.json` skills array; the old name `skills-index.json` was ambiguous with the site's compact index)
- **Hash record split into `skills-hash.json`**: the manifest hash is stored in a separate `<cache-dir>/skills-hash.json` (`{ baseUrl, fetchedAt, hash }`) instead of being embedded in the index cache file; both files are written atomically (tmp+rename)
- **Legacy migration**: an existing `skills-index.json` (hash embedded) is still read as a valid cache; after the next successful index write it is removed automatically. `clean --keep-index` preserves `skills.json`, `skills-hash.json` and the legacy file; `clean` / `clearSkillsIndexCache` remove all three

### Tests

- New unit tests: hash stored in `skills-hash.json` next to `skills.json`; legacy `skills-index.json` cache is reused without download and migrated (removed) on the next write; dry-run no-write assertion covers both new files

## [3.4.0] - 2026-11-23

### Changed

- **Hash-based index freshness (replaces the 1-day TTL on getskill.work)**: `fetchSkillsIndex` now probes `<base-url>/manifest.json` (~1KB, ≤5s timeout) on every access and compares its `hash` with the cached index hash — matching hashes reuse the local cache without re-downloading (regardless of cache age, and even with `forceRefresh` / `update` / `--refresh`); a changed hash downloads the versioned index path advertised by the manifest (`/v/<hash>/skills.json`, with a one-shot fallback to `/data/skills.json` on 404/410). The cache file now records `hash`
- **Graceful degradation**: sources without `manifest.json` (404/invalid payload) keep the legacy 1-day TTL flow; when the manifest is unreachable and a cache exists, the stale cache is served immediately (offline search stays fast); a failed index download still falls back to the stale cache

### Added

- `index.hash` in JSON envelopes (search/index/show/install/update) and in `status --json` index info; `status` text output shows the cached hash

### Tests

- 135 unit tests (was 131): manifest hash match/change, `forceRefresh` under hash mode, legacy TTL fallback, unreachable-manifest offline fallback; live-smoke `--refresh` check now accepts hash-verified cache hits

## [3.3.1] - 2026-11-22

### Fixed

- **`update --force` wiring**: 3.3.0 added `UNMANAGED_SKILL` protection inside `updateSkill()`, but the CLI never forwarded `--force` (single update, `update --dry-run`, `update --all` and its dry-run), leaving the documented escape hatch unusable. `--force` is now forwarded end-to-end (`UpdateAllOptions.force` added); `update --dry-run` mirrors the protection (`action: "blocked"`, `ok: false`, non-zero exit) and honors `--force` exactly like real execution

### Docs

- README synced with current behavior: dry-run gating / zero-write contract (no index-cache writes), install/update unmanaged-directory protection and plan fields, `clean` directory-overlap guard, consolidated security-boundary list

## [3.3.0] - 2026-11-22

Follow-up security & interaction audit (items H7–H8 / S2-install / S3-strict / N9–N10). All findings were reproduced against 3.2.1 before fixing.

### Security

- **H7 redirect policy bypass fixed**: `request()` / `downloadFile()` now enforce the same-origin policy on every redirect hop, not just the initial URL — a malicious or compromised index server can no longer use a 302 to slip a cross-origin package past `assertPackageUrlAllowed` (`GETSKILL_ALLOW_CROSS_ORIGIN=1` still opts out)
- **H8 `clean` directory-overlap guard**: `clean` (and `clean --dry-run`) refuses to run when the cache dir (or a legacy cache dir) equals or contains the skills dir (`INVALID_ARGS`), preventing a misconfigured `cache-dir` from wiping installed skills
- **S2 extended to install/update**: installing/updating over an existing skill directory that has no getskill install record for the current skills dir is refused (`UNMANAGED_SKILL`) instead of silently overwriting manual content; `--force` confirms the overwrite. `install --dry-run` mirrors this (`action: "blocked"`, `ok: false`)
- **S3 strict containment**: a tampered `state.repoPath` equal to the cache root or `~/.getskill` itself is no longer deleted on uninstall (previously `isPathWithin` allowed equality, so uninstall could delete the whole home dir including config/state); paths containing the skills dir are also skipped

### Robustness / Agent contract

- **N9 UTF-8 chunk-boundary corruption fixed**: text responses are collected as bytes and decoded once, so multi-byte characters split across TCP chunks no longer turn into U+FFFD (previously corrupted Chinese descriptions in the index could break JSON parsing or did-you-mean matching)
- **N10 `install/update --dry-run` honesty**: plans now enforce the same `TARGET_NOT_CONFIGURED` gate as real execution (previously a dry-run could report `ok: true` while the real install was refused), and dry-run index refreshes no longer write `skills-index.json` (`FetchIndexOptions.noCacheWrite`), keeping the "no writes" promise

## [3.2.1] - 2026-11-22

Security & robustness hardening release (audit items S1–S5 / H1–H6 / M1–M10 / N1–N8). JSON envelopes only gain fields; no fields were removed.

### Security

- **S1 (critical) path traversal fixed**: `normalizeSkillName` accepted `.`/`..`, so `getskill uninstall ..` resolved to the agent root directory and `rmSync` deleted it. All skill names are now validated by the new `lib/safe-name.ts` (`assertSafeSkillName`) at the CLI entry (`normalizeCliSkillArgument`) and at every state boundary; install/uninstall targets must resolve exactly one level under the skills directory (`assertContainedChildPath`, defense in depth). Rejected: `.`/`..`, `:` (drive/NTFS ADS), control characters, Windows reserved device names (CON/NUL/COM1-9/LPT1-9), trailing dot/space → `INVALID_ARGS`
- **S2 unmanaged-directory protection**: `uninstall` now refuses to delete directories without a getskill install record for the current skills dir (`UNMANAGED_SKILL`, new error code); explicit `--force` required. `uninstall --dry-run` mirrors this (`action: "blocked"`, `ok: false`, non-zero exit) and reports `managed` / `local_modified`
- **S3 `repoPath` containment**: the extracted-package path recorded in state is only deleted when it lies inside the cache root or `~/.getskill` (`isPathWithin`); tampered/migrated records pointing elsewhere are skipped with a warning
- **S4 zip hardening** (`lib/unzip.ts`): per-entry 20MB / total 200MB decompression limits (`inflateRawSync` `maxOutputLength` + declared-size precheck, zip-bomb safe even with lying headers), CRC32 verification per entry, symlink entries rejected; all extraction failures now throw `EXTRACT_ERROR` (new code). Packages without skill `.md` files throw `PACKAGE_INVALID` (new code)
- **S5 zip entry segment validation**: entry path segments reject ADS/drive characters, reserved device names, control characters and trailing dot/space (previously only `..`/absolute paths were blocked)
- **H6 transport policy**: package downloads must be same-origin with the index (`base-url`); cross-origin package URLs are refused by default (`NETWORK_ERROR`) unless `GETSKILL_ALLOW_CROSS_ORIGIN=1`. HTTPS→HTTP downgrade redirects are refused; plain-HTTP non-loopback downloads warn. Search/show URL display is unaffected

### Robustness

- **H1 Windows reload hook fixed**: `executeCommand` runs via shell on win32 so npm `.cmd` shims (e.g. `openclaw gateway restart`) actually execute — `reloaded` is no longer permanently `false` on Windows
- **H2 command timeout**: reload commands time out after 60s (`GETSKILL_RESTART_TIMEOUT_MS` override) with a 1MB output capture cap and single-settle guard
- **H3 state file integrity**: `state.json` writes are atomic (tmp+rename); a corrupt file is warned about once, backed up as `state.json.corrupt-<timestamp>` and treated as empty instead of silently wiping records
- **H4 concurrent installs**: unique temp zip/extract directory names per fetch; the canonical cache dir is swapped in only after successful extraction (with one retry on concurrent swap)
- **H5 response size caps**: 10MB for text responses (index etc.), 100MB for package downloads; over-limit transfers are aborted and partial files cleaned up. Package size mismatches vs the index `size` field produce a warning
- **M9 stale-lock race**: stale state locks are reclaimed via rename-claim so concurrent reclaimers no longer delete each other's fresh locks

### Agent contract

- **N1 semver correctness** (`lib/version.ts`): prereleases sort below the matching release (`1.0.0-beta < 1.0.0`, proper dot-identifier ordering), build metadata ignored; non-semver values (e.g. `unknown`) sort below any semver version — dirty records trigger one corrective update instead of being permanently "up to date"
- **N2 `warnings[]` in install/update envelopes** (single and batch): skipped symlinks/oversized files and package-size mismatches are now visible to JSON agents, not just stderr
- **Did-you-mean for skills**: `SKILL_NOT_FOUND` errors carry `error.suggestions` (top-3 index ids within edit distance 2, computed offline from the cached index) in both single and batch envelopes
- **`--refresh` for install/update**: force an index-cache refresh before resolving the skill
- **`update --all --dry-run` aligned with real execution**: only `SKILL_NOT_FOUND` counts as `stale`; other errors are failed plans (`ok: false`) with non-zero exit; envelope includes `index` meta
- **`clean --dry-run`**: returns `would_remove` path list without deleting anything
- **`status --json` additions**: `cli_version`, `lock_pid`, `lock_stale` (text output shows lock pid/staleness too)
- **Batch envelopes**: install/update batches now include `index` meta and per-item `warnings`; uninstall batches include `agent` and per-item `managed`; single uninstall includes `managed`
- **`--help --json`**: adds `exit_codes`, the three new error codes and new env vars; help text documents the security boundaries
- Duplicate options keep the last value with a stderr warning; `--version=true/false/…` boolean literals are rejected (`INVALID_ARGS`); `--brief`/index truncation is Unicode-codepoint-safe (no split surrogate pairs)
- Content hashes are computed over raw file bytes (binary files no longer false-positive as locally modified); `local_modified` is not reported when the hash cannot be computed
- Removed dead `repositoryHasSkillFile` export

### Compatibility notes

- Content-hash algorithm changed (utf8 string → raw bytes): existing installs may report `local_modified: true` once until reinstalled/updated
- Records with non-semver versions (e.g. `unknown`) now trigger one update instead of being skipped forever
- Cross-origin package URLs are refused by default (opt-in via `GETSKILL_ALLOW_CROSS_ORIGIN=1`)
- Uninstalling a directory without an install record now requires `--force` (`UNMANAGED_SKILL`)
- JSON envelopes only gain fields (`warnings`, `suggestions`, `managed`, `cli_version`, `lock_pid`, `lock_stale`, `exit_codes`, batch `index`); no fields were removed

### Tests

- 121 unit tests (was 81): new `tests/safe-name.test.ts`, `tests/version.test.ts`; extended unzip (CRC/symlink/ADS/limits/bomb), state (S1/S2/S3, atomic write, corrupt backup), network (cross-origin policy), cli-args (`--refresh`, duplicates), agent-contract (unmanaged refusal, warnings, non-semver update, suggestions, blocked dry-run, status/clean/help fields)
- Live-registry smoke extended to 62 checks (was 54), including traversal rejection, `--force` flows, `--refresh`, suggestions, `clean --dry-run` and the new status/help fields

## [3.2.0] - 2026-11-22

### Fixed (contract holes — agents could misread success/failure)

- **Unknown commands no longer print help with exit 0**: they now fail with an `INVALID_ARGS` envelope (plus a "did you mean …" suggestion) and a non-zero exit code. Unknown flags (`--josn`), missing flag values (`--limit` with no number) and invalid numeric values (`--limit abc`, `--page 0`) are rejected the same way instead of being silently ignored
- **`config` errors go through the envelope**: `handleConfigCommand` no longer calls `process.exit(1)` directly; usage/validation errors throw `GetSkillError('INVALID_ARGS')` (config key/agent/base-url validation in `lib/config.ts` included), so `--json` callers always get `{ command: "config", error: { code, message } }`
- **`update --all` partial failures exit non-zero**: the envelope now includes `succeeded` / `skipped` / `failed` counts, per-item `status` (`updated` / `up_to_date` / `stale` / `missing` / `failed`) and `code`, plus the `pruned` list; any real failure sets exit code 1
- **`uninstall` of a non-existent skill reports `status: "not_installed"`** instead of `"removed"`
- **Error envelopes echo context**: `skill` (install/update/uninstall/show/inspect) and `keyword` (search) are included; command aliases `get`/`download` are normalized to `install` in the envelope
- **Case-normalization asymmetry fixed**: installs now use the canonical `entry.id` (resolved against existing local dirs/records via `resolveLocalSkillName`), and uninstall/inspect resolve names case-insensitively against state keys and real on-disk directory names (Windows NTFS-safe). `install PDF-Toolkit` followed by `uninstall pdf-toolkit` now works and leaves no stale state
- **Extra positional arguments are rejected** for `search` / `show` / `inspect` / `update --all` instead of being silently dropped; `install` / `update` / `uninstall` accept multiple names as an explicit batch operation
- **`--json` is honored even when argument parsing itself fails** (raw-arg fallback scan)

### Added (capabilities)

- **`getskill status [--json]`**: one-shot preflight combining config/target gate, index-cache age, installed skills (with versions/managed), stale records (dir manually deleted) and state-lock status
- **`--dry-run` for install / update / update --all / uninstall**: read-only plans (`action`: install/update/skip/downgrade/missing/stale/remove/none, current/target version, `local_modified`), no downloads or writes
- **Batch install/update/uninstall**: `getskill install a b c --json` returns `{ total, succeeded, failed, results[] }` with per-item error codes; non-zero exit on any failure
- **Activation signals in install/update envelopes**: `skill_md_path`, `next_step`, `reload_command`, `reloaded` — the previously dead `restartAgentGateway` hook is now actually invoked after successful installs/updates (preset command or `GETSKILL_RESTART_CMD`)
- **Index freshness in envelopes**: `index: { fetched_at, source: remote|cache|stale-cache, stale }` on search/index/show/install/update
- **Search pagination metadata**: `total` / `page` / `limit` / `has_more` (symmetric with `index`); multi-word keywords are tokenized with AND semantics (`search "pdf merge"` works)
- **`--json` for every command**: `path`, `agents`, `config get/set/unset/path`, `clean`, `--version`, and `--help --json` (machine-readable command table with flags/error codes/env vars)
- **`list --json` returns details**: `skills[]` with `name` / `version` / `managed` / `skill_dir` / `updated_at` (directory scan merged with state); `names[]` kept for compatibility
- **Local-modification detection**: installs store a content hash (`contentHash` in state); overwriting a modified skill warns and sets `local_modified: true` in the envelope; `inspect` reports `local_modified`
- **`--timeout <ms>`** global flag overriding the 60s network timeout
- **`clean --keep-index`** preserves `skills-index.json`; `clean --json` reports what was removed
- **`AMBIGUOUS_SKILL` error code** when a normalized name matches multiple distinct index ids
- `--` terminator; `--json=0/no/off` parsed as false; value flags never swallow a following command name
- 28 new unit/CLI tests (81 total): strict parsing, semver, canonical naming, no-downgrade, local-modified, missing-dir skip, missing+delisted pruning, ambiguity, HTML fallback rejection, pagination meta, managed list, and spawned-process JSON envelope checks; `npm run test:smoke` runs a 54-check full-feature smoke against the live registry using the built CLI in an isolated temp environment

### Changed

- **Semver comparison** (`lib/version.ts`): `suggested_action: skip` and install/update skip now mean "local version ≥ site version" (numeric per-segment compare, `1.10.0 > 1.9.0`); silent downgrades are impossible unless an explicit older `--version` is requested
- **`update --all` no longer resurrects manually deleted skills**: records whose install dir is missing are reported as `status: "missing"` and skipped (reinstall explicitly with `install`); if such a skill is also delisted from the index it is reported as `stale` and cleaned by `--prune` (previously these records could never be pruned)
- `fetchSkillMarkdown` rejects HTML bodies (SPA fallback / error pages) instead of returning them as SKILL.md
- `search --brief` also strips redundant `git_url` / `clone_url` / `html_url` / `download_url` fields to save agent context
- `index --json` payloads carry `mode: "categories" | "list"` (and `category_count`) to disambiguate `count`; empty-category hints suggest similar category names
- Install/update critical section (file copy + state write) is covered by the state lock as a whole (reentrant in-process); index cache writes are atomic (tmp + rename)
- `updateAllSkills()` now returns `{ results, pruned }`; `restartAgentGateway()` returns `{ attempted, ok, command }`

## [3.1.0] - 2026-11-22

### Added

- **Agent-friendly JSON everywhere**: `install` / `update` (single and `--all`) / `uninstall` / `list` / `inspect` now support `--json` with a result envelope (`command`, `status`, `skill`, `version`, `install_dir`, `up_to_date`, …). Progress logs are redirected to stderr so stdout stays pure JSON
- **Structured error codes** (`lib/errors.ts`): failures throw `GetSkillError` with a machine-readable `code` (`NETWORK_ERROR`, `SKILL_NOT_FOUND`, `VERSION_NOT_AVAILABLE`, `TARGET_NOT_CONFIGURED`, `STATE_LOCKED`, `INVALID_ARGS`); with `--json`, any command prints `{ command, error: { code, message } }` to stdout and exits non-zero
- **Search failure vs. no results**: `searchSkills` now throws `NETWORK_ERROR` when the index cannot be fetched and no cache exists (previously it silently returned `[]`, indistinguishable from "no matches"); offline fallback to a stale cache still works. `index_file` is only included in the no-results payload when the file actually exists
- `search --limit N --page N` pagination and `search --brief` (descriptions truncated to ~120 characters) to save agent context
- New `getskill index` command for compact full-index browsing: `--categories` lists categories with counts; `--category <name>` lists compact entries (`name` / truncated `description` / `version` / `category`, 100 per page, `--limit` / `--page` supported). Empty search results now point agents to these commands instead of reading the multi-MB raw index file
- New `getskill show <name>` command: previews the skill's `SKILL.md` from the registry (`<base-url>/skills/<id>/SKILL.md`), falling back to the local installed/cached copy; `--json` returns `skill_md` plus `source` (`remote` / `local`)
- Empty search results guide the agent to browse the full index: text output prints the local index file path (when present) and the online index URL; `search --json` adds `message` / `hint` / `index_file` / `index_url` when `count` is 0
- **State lockfile** (`state.json.lock`): install-state writes (`updateInstallState` / `removeInstallState` / `pruneInstallState`) are serialized across processes; locks older than 30s are reclaimed as stale, waiting longer than 5s (configurable via `GETSKILL_STATE_LOCK_TIMEOUT_MS`) fails with `STATE_LOCKED`
- `skill/getskill/SKILL.md`: a ready-to-publish skill package describing the getskill agent workflow (search → decide → install/update, index browsing, JSON envelopes, error codes)
- Unit tests: boolean flag parsing, search error codes, offline fallback, `SKILL_NOT_FOUND` / `VERSION_NOT_AVAILABLE`, `fetchSkillMarkdown`, search pagination, uninstall gate, stale-lock reclamation and `STATE_LOCKED` timeout (53 tests total)

### Fixed

- Boolean flags (`--json`, `--force`, `--all`, `--prune`, `--keep-cache`, `--brief`, `--categories`, `--help`) no longer swallow the next token: `getskill --json search pdf` and `getskill uninstall --keep-cache <name>` now work; `--json=false` is honored
- `list --json` no longer leaks the "技能目录不存在" notice into stdout (logged at debug level on stderr)

### Changed

- **Safety gate extended to `uninstall`**: like install/update, it refuses to run when the skills directory only comes from auto-detection (`TARGET_NOT_CONFIGURED`), preventing accidental deletion in another agent's directory
- Missing-argument usage errors now go through the unified error envelope (`INVALID_ARGS`) instead of ad-hoc stdout messages
- Argument parsing extracted to `lib/cli-args.ts`; help/README/EXAMPLES/architecture docs updated for the new commands and JSON contract

## [3.0.0] - 2026-11-22

### Changed

- **Breaking (safety gate)**: `install` / `update` / `update --all` now require an explicitly configured target: `agent` or `skills-dir` must come from a CLI flag, environment variable, or the config file. When the skills directory would only come from auto-detection (`agent = auto` with no explicit settings), these commands fail with guidance instead of silently installing into a possibly wrong agent directory. Read-only commands (`search`, `list`, `path`, `inspect`, `agents`, `config get`) are unaffected; auto-detection still powers their display output
- `debug` logs now go to stderr, and the one-time legacy install-state migration notice is logged at debug level, keeping `search --json` stdout pure JSON

### Added

- `assertExplicitSkillsDir()` in `lib/config.ts`, enforced at the entry of `downloadSkill` / `updateSkill` / `updateAllSkills` before any network request or file write
- Unit tests covering the gate (reject on detect, allow via file/env/CLI, re-close after `config unset`)
- Local skills-index cache at `<cache-dir>/skills-index.json` with a 1-day TTL: searches read the cache first, stale caches are re-downloaded, and a failed download falls back to the stale cache (offline search). `update` / `update --all` force one refresh per process; `clean` removes the cache
- Search results now include the local install state: `installed`, `installed_version`, and `suggested_action` (`skip` = same version installed, `update` = newer version available, `install` = not installed), shown as a `本地: …` line in text output
- Idempotent `install`: skips the download when the same version is already installed; new `--force` flag to reinstall anyway
- Clarified the agent workflow: `search` only returns candidate skills with descriptions and local install state (never installs anything); the agent decides which skill it needs and runs `install` / `update` itself. Search output now ends with an explicit hint, local-state lines use optional wording ("如需要: …"), and help/README/EXAMPLES document the search → decide → install/update flow
- Unit tests for index caching, offline fallback, install-state annotation, and install/update skip behavior (local HTTP server)

## [2.1.0]

### Added

- Agent-agnostic skill installation: built-in presets for Claude Code, OpenClaw, Codex, Cursor, Gemini CLI, Qwen Code, GitHub Copilot CLI, Amp, OpenCode, and a generic `~/.agent/skills` directory
- Automatic agent detection (`agent = auto`) based on previous install records and existing skills directories
- Arbitrary agent support through `skills-dir` (config), `--skills-dir` (per command), or `GETSKILL_SKILLS_DIR`
- Persistent configuration in `~/.getskill/config.json` with `getskill config get|set|unset|path|agents`
- New `getskill agents` command listing presets and the active one
- Global per-invocation flags `--agent`, `--skills-dir`, `--cache-dir`, `--base-url`
- `getskill update --all --prune` to clean install records for skills that no longer exist in the index
- Environment variables `GETSKILL_AGENT`, `GETSKILL_SKILLS_DIR`, `GETSKILL_CACHE_DIR`, `GETSKILL_HOME`, `GETSKILL_STATE_FILE`, `GETSKILL_RESTART_CMD`
- Unit tests for config resolution/persistence and per-directory install state filtering

### Changed

- **Breaking (paths)**: config, install state, and cache now live under `~/.getskill` (`config.json`, `state.json`, `cache/`) instead of `~/.openclaw/getskill` and `~/.openclaw/skills-cache`; the legacy state file is migrated automatically on first run
- `config set` now persists values (previously in-memory only, lost after the process exited); `getskill config set <URL>` remains supported as an alias for `base-url`
- `getskill inspect` reports the agent, skills directory, cache directory, and the real extracted skill root
- `getskill update --all` reports skills missing from the index as skipped instead of failed
- `getskill list` / `path` show the active agent and its skills directory
- The optional post-install reload hook only runs when the agent preset defines a restart command or `GETSKILL_RESTART_CMD` is set (`restartOpenClawGateway` → `restartAgentGateway`)
- Node.js requirement corrected to `>=18` in `package.json`
- CLI parsing now accepts global flags before the command (e.g. `getskill --agent cursor path`)

## [2.0.0]

### Removed

- **Breaking**: removed the `publish` command and all Git-related code (Git detection, Git installer download, `skill-validator`); the CLI now focuses on the three core features: search, download (install), and update
- Removed principle/internals documentation sections; docs now describe supported functionality only

## [1.2.0]

### Changed

- **Breaking (backend migration)**: getskill.work moved to Cloudflare static hosting; the CLI now reads the static skill index at `https://getskill.work/data/skills.json` instead of the Gitea search API
- Skill install/update now downloads `https://getskill.work/skills/<id>.zip` and extracts it locally with a dependency-free ZIP implementation — Git is no longer required for search/install/update
- Updates are version-based: locally recorded skill versions are compared against the remote index version
- `search` output now includes version, category, and download URL
- `publish` now requires a user-provided Git remote (`--repo <git-url>`); official registry login/auto-create was removed

### Added

- `lib/unzip.ts`: built-in ZIP parsing/extraction with path traversal protection and wrapper-directory resolution
- Unit tests for static index helpers and ZIP extraction (`tests/network.test.ts`, `tests/unzip.test.ts`)
- No-auth end-to-end smoke test `test-pdf-flow.ts` (search → install → list → update check)

### Previous (pre-1.2.0 unreleased work)

- Full source migration to TypeScript with compiled `dist/` output
- Modular CLI entry based on `main.ts` + `lib/*.ts` helpers
- Vitest unit tests and GitHub Actions CI workflow
- ESLint / Prettier quality gates
- Contributor and architecture documentation
- `update --all`, `uninstall`, and `inspect` CLI commands
- `search --json`, `install/update --version`, and enhanced `publish` CLI support
- Publishing runs lint + tests before release
- Hardened command execution to avoid shell injection and stopped persisting registry tokens in Git remote URLs
- Password prompts are now masked, and the npm package ships runtime artifacts only

## [1.1.8] - Existing Release

### Features

- Search, install, update, list, clean, and config commands
- Cross-platform skill and cache directory management
- Git auto-detection and install guidance
