#!/usr/bin/env node

import fs from 'fs';
import path from 'path';

import {
    AGENT_PRESETS,
    applyRuntimeOverrides,
    assertExplicitSkillsDir,
    getAgentLabel,
    getAgentName,
    getAgentRestartCommand,
    getBaseUrl,
    getConfigFilePath,
    getConfigSummary,
    getLegacyCacheDirectories,
    getSkillsCacheDirectory,
    getSkillsDirectory,
    getStateFilePath,
    listAgents,
    normalizeConfigKey,
    readConfigFile,
    setAgent,
    setBaseUrl,
    setCacheDir,
    setConfigValue,
    setRequestTimeoutOverride,
    setSkillsDir,
    unsetConfigValue
} from './lib/config';
import logger from './lib/logger';
import { GetSkillError, getErrorCode } from './lib/errors';
import { parseCommandOptions, positiveIntOption } from './lib/cli-args';
import { isPathWithin } from './lib/safe-name';
import {
    activationFields,
    buildStatusPayload,
    collectStatus,
    editDistance,
    errorMessage,
    errorPayload,
    getCliVersion,
    habitSkillField,
    maintenanceHint
} from './lib/envelope';
import { runMcpServer } from './lib/mcp';
import {
    fetchSkillMarkdown,
    fetchSkillsIndex,
    findSkillIndexEntry,
    getResolvedSkillsIndexUrl,
    getSkillsIndexCacheFilePath,
    getSkillsIndexMeta,
    matchSkillIndexEntry,
    searchSkills,
    searchSkillsPage
} from './lib/network';
import {
    copySkillFiles,
    getInstalledSkillInfo,
    listLocalSkills,
    listLocalSkillsDetailed,
    listInstalledSkillNames,
    pruneInstallState,
    recordMatchesCurrentSkillsDir
} from './lib/state';
import {
    cloneOrUpdateRepo,
    downloadSkill,
    restartAgentGateway,
    uninstallSkill,
    updateAllSkills,
    updateSkill
} from './lib/skill-manager';
import { compareVersions } from './lib/version';
import type { SkillIndexEntry } from './lib/types';

export function printHelp(): void {
    console.log(
        'GetSkill - AI agent skill manager (getskill.bot · Cloudflare static hosting)'
    );
    console.log('');
    console.log('Usage:');
    console.log('  getskill --help               - Show this help');
    console.log('  getskill --version            - Show the CLI version');
    console.log('  getskill search <keyword>     - Search skills in the index');
    console.log('  getskill search <keyword> --json - Search results as JSON');
    console.log(
        '  getskill search <keyword> --limit N --page N - Pagination (default 20 per page)'
    );
    console.log(
        '  getskill search <keyword> --brief - Truncate descriptions to ~120 chars (saves context)'
    );
    console.log(
        '  getskill index --categories   - List skill categories with counts (browse the full index)'
    );
    console.log(
        '  getskill index --category <category> --json - Compact skill list (default 100 per page, --limit/--page adjustable)'
    );
    console.log(
        '  getskill show <skill>         - Preview a skill SKILL.md (remote first, local fallback)'
    );
    console.log(
        '  getskill install <skill>      - Install a skill by downloading its zip over HTTPS'
    );
    console.log(
        '  getskill install <skill> --version <tag> - Install a specific version (must match the current site version)'
    );
    console.log(
        '  getskill install <skill> --force - Force reinstall (same version is skipped by default; also confirms overwriting unmanaged manual directories)'
    );
    console.log(
        '  getskill install/update <skill> --refresh - Explicitly refresh the index (no re-download when the hash matches)'
    );
    console.log(
        '  getskill update <skill>       - Check the online version and update the skill'
    );
    console.log(
        '  getskill update <skill> --version <tag> - Update to a specific version'
    );
    console.log(
        '  getskill update --all         - Update all installed skills'
    );
    console.log(
        '  getskill update --all --prune - Update all and prune local records of skills removed from the index'
    );
    console.log(
        '  getskill update --all --dry-run - Preview the batch update (read-only, no writes)'
    );
    console.log('  getskill uninstall <skill>    - Uninstall a local skill');
    console.log(
        '  getskill uninstall <skill> --force - Also remove unmanaged manual skill directories (refused by default)'
    );
    console.log(
        '  getskill install/update/uninstall <name1> <name2> ... - Batch operations (per-item results + counts)'
    );
    console.log(
        '  getskill install <skill> --dry-run - Preview an install (returns a plan; no download, no writes)'
    );
    console.log(
        '  getskill inspect <skill>      - Show local install and cache status'
    );
    console.log('  getskill list                 - List local skills');
    console.log(
        '  getskill status               - One-shot view of config/index cache/installed skills/stale records/lock status'
    );
    console.log(
        '  getskill path                 - Show the agent and directory/config file paths'
    );
    console.log(
        '  getskill agents               - List supported agents and the active one'
    );
    console.log(
        '  getskill config get [key]     - View config (base-url / agent / skills-dir / cache-dir)'
    );
    console.log('  getskill config set <key> <value> - Persist a config value');
    console.log(
        '  getskill config unset <key>   - Remove a config value, restore auto-detection/defaults'
    );
    console.log('  getskill clean                - Clean the download cache');
    console.log(
        '  getskill clean --keep-index   - Clean the cache but keep the index cache skills.json / skills-hash.json'
    );
    console.log(
        '  getskill clean --dry-run      - Preview cleanup (list paths to be removed, no deletion)'
    );
    console.log(
        '  getskill mcp                  - Run a zero-dependency MCP stdio server (JSON-RPC over stdin/stdout)'
    );
    console.log('');
    console.log(
        'Note: install/update require an explicit agent or skills-dir (config/flags/env vars);'
    );
    console.log(
        '      an auto-detected-only skills directory is rejected to avoid installing into the wrong agent.'
    );
    console.log(
        'Notes: the skills index is cached at <cache-dir>/skills.json (hash in skills-hash.json), validated against the site manifest hash;'
    );
    console.log(
        '      search results include local install status (installed/installed_version/suggested_action).'
    );
    console.log(
        '      search only returns candidate skills and descriptions; it never auto-installs. The agent decides and runs install/update itself.'
    );
    console.log(
        '      All commands support --json (progress logs go to stderr, stdout is pure JSON); --help --json prints a machine-readable command table.'
    );
    console.log(
        '      getskill mcp exposes the same logic as MCP tools (getskill_search/getskill_show/getskill_install/getskill_update/getskill_status); stdout carries only JSON-RPC responses.'
    );
    console.log(
        '      On error, --json prints { command, skill?, error: { code, message, suggestions? } } and exits non-zero'
    );
    console.log(
        '      (NETWORK_ERROR / SKILL_NOT_FOUND / VERSION_NOT_AVAILABLE / TARGET_NOT_CONFIGURED / STATE_LOCKED / INVALID_ARGS / AMBIGUOUS_SKILL / EXTRACT_ERROR / PACKAGE_INVALID / UNMANAGED_SKILL).'
    );
    console.log(
        '      SKILL_NOT_FOUND includes suggestions (similar skill names from the local index); install/update envelopes include warnings[] (non-fatal warnings such as skipped symlinks/oversized files).'
    );
    console.log(
        '      Unknown commands/options and invalid numeric values always report INVALID_ARGS; batch operations exit non-zero when any item fails.'
    );
    console.log(
        '      Version comparison uses semver: install/update skip when the local version is no lower than the site version (no silent downgrades); non-semver versions (e.g. unknown) rank below any release.'
    );
    console.log(
        '      Security: skill packages download only from the index origin by default (GETSKILL_ALLOW_CROSS_ORIGIN=1 to allow); HTTPS→HTTP downgrade redirects are rejected; zip extraction enforces 20MB per-file / 200MB total limits, verifies CRC, and rejects symlinks.'
    );
    console.log(
        '      install/update envelopes include next_step/skill_md_path/reload_command/reloaded/local_modified/index/maintenance fields;'
    );
    console.log(
        '      after finishing the user task, follow the maintenance hint: update/uninstall skills, clean the cache, upgrade getskill itself.'
    );
    console.log('');
    console.log(
        'Global flags (apply to this invocation only, never written to the config file):'
    );
    console.log(
        `  --agent <name>      Target agent: auto, ${AGENT_PRESETS.map(
            (preset) => preset.name
        ).join(', ')}`
    );
    console.log('  --skills-dir <path> Any agent skills directory');
    console.log('  --cache-dir <path>  Download/extraction cache directory');
    console.log('  --base-url <url>    Skills index site URL');
    console.log(
        '  --timeout <ms>      Network request timeout (default 60000 ms)'
    );
    console.log(
        '  -V <tag>            Skill version for install/update (-v/--version is the CLI version)'
    );
    console.log(
        '  --                  Stop option parsing; everything after is positional'
    );
    console.log('');
    console.log('Environment variables:');
    console.log('  GETSKILL_AGENT, GETSKILL_SKILLS_DIR, GETSKILL_CACHE_DIR');
    console.log(
        '  GETSKILL_BASE_URL, GETSKILL_HOME, GETSKILL_RESTART_CMD, GETSKILL_LOG_LEVEL'
    );
    console.log(
        '  GETSKILL_ALLOW_CROSS_ORIGIN=1 allows cross-origin package downloads; GETSKILL_STATE_LOCK_TIMEOUT_MS state-lock wait timeout; GETSKILL_RESTART_TIMEOUT_MS reload command timeout'
    );
    console.log('');
    console.log('Examples:');
    console.log('  getskill search pdf --json');
    console.log('  getskill install pdf-toolkit');
    console.log('  getskill update --all');
    console.log('  getskill inspect pdf-toolkit');
    console.log('  getskill config set agent claude');
    console.log('  getskill config set skills-dir ~/.my-agent/skills');
    console.log('  getskill --agent cursor install pdf-toolkit');
    console.log('');
    console.log(`Site: ${getBaseUrl()}`);
    console.log(
        `Skills index: ${getBaseUrl()}/manifest.json (versioned index: /v/<hash>/skills.json)`
    );
    console.log(`Agent: ${getAgentName()} (${getAgentLabel()})`);
    console.log(`Skills directory: ${getSkillsDirectory()}`);
    console.log(`Cache directory: ${getSkillsCacheDirectory()}`);
    console.log(`Config file: ${getConfigFilePath()}`);
}

/** --help --json 的机器可读命令表。 */
function buildHelpPayload(): Record<string, unknown> {
    return {
        command: 'help',
        version: getCliVersion(),
        commands: [
            {
                name: 'search',
                usage: 'getskill search <keyword> [--json] [--brief] [--limit N] [--page N]',
                description:
                    'Search skills (space-separated AND matching) with local install status and pagination metadata'
            },
            {
                name: 'index',
                usage: 'getskill index [--categories | --category <category>] [--json] [--limit N] [--page N]',
                description:
                    'Browse the full skills index (category counts or compact skill list)'
            },
            {
                name: 'show',
                usage: 'getskill show <skill> [--json]',
                description: 'Preview SKILL.md (remote first, local fallback)'
            },
            {
                name: 'install',
                usage: 'getskill install <skill...> [--json] [--version <tag>] [--force] [--refresh] [--dry-run]',
                description:
                    'Install skills (multiple names for batch; aliases get/download)'
            },
            {
                name: 'update',
                usage: 'getskill update <skill...> [--version <tag>] [--refresh] [--force] | --all [--prune] [--force] [--json] [--dry-run]',
                description:
                    'Update skills; --all updates in batch and exits non-zero on failure'
            },
            {
                name: 'uninstall',
                usage: 'getskill uninstall <skill...> [--keep-cache] [--force] [--json] [--dry-run]',
                description:
                    'Uninstall skills (batch supported; status=not_installed when absent; unmanaged manual directories are refused by default, require --force)'
            },
            {
                name: 'list',
                usage: 'getskill list [--json]',
                description: 'List local skills (with version and managed flag)'
            },
            {
                name: 'inspect',
                usage: 'getskill inspect <skill> [--json]',
                description:
                    'Show install/cache/local-modification status of one skill'
            },
            {
                name: 'status',
                usage: 'getskill status [--json]',
                description:
                    'One-shot view of config/directories/index cache/installed skills/stale records/lock status'
            },
            {
                name: 'path',
                usage: 'getskill path [--json]',
                description: 'Show the agent and directory/config file paths'
            },
            {
                name: 'agents',
                usage: 'getskill agents [--json]',
                description: 'List supported agent presets and the active one'
            },
            {
                name: 'config',
                usage: 'getskill config get|set|unset [key] [value] [--json]',
                description: 'View/persist/remove config values'
            },
            {
                name: 'clean',
                usage: 'getskill clean [--keep-index] [--dry-run] [--json]',
                description:
                    'Clean the download cache (includes the index cache by default, --keep-index keeps it; --dry-run only lists paths to be removed)'
            },
            {
                name: 'mcp',
                usage: 'getskill mcp',
                description:
                    'Zero-dependency MCP stdio server (JSON-RPC 2.0, line-delimited JSON over stdin/stdout): tools getskill_search/getskill_show/getskill_install/getskill_update/getskill_status reuse the CLI logic and gates; stdout carries only protocol responses'
            },
            {
                name: 'version',
                usage: 'getskill --version [--json]',
                description: 'Show the CLI version'
            }
        ],
        global_flags: [
            '--json',
            '--agent <name>',
            '--skills-dir <path>',
            '--cache-dir <path>',
            '--base-url <url>',
            '--timeout <ms>',
            '--dry-run',
            '--',
            '-V <tag> (skill version)',
            '-v/--version (CLI version)'
        ],
        error_codes: [
            'NETWORK_ERROR',
            'SKILL_NOT_FOUND',
            'VERSION_NOT_AVAILABLE',
            'TARGET_NOT_CONFIGURED',
            'STATE_LOCKED',
            'INVALID_ARGS',
            'AMBIGUOUS_SKILL',
            'EXTRACT_ERROR',
            'PACKAGE_INVALID',
            'UNMANAGED_SKILL',
            'UNKNOWN_ERROR'
        ],
        exit_codes: {
            '0': 'Success (including no-op cases such as up_to_date/skipped/not_installed)',
            '1': 'Command failed or a batch operation has failed items (with --json, stdout still prints the result/error envelope)'
        },
        env_vars: [
            'GETSKILL_AGENT',
            'GETSKILL_SKILLS_DIR',
            'GETSKILL_CACHE_DIR',
            'GETSKILL_BASE_URL',
            'GETSKILL_HOME',
            'GETSKILL_STATE_FILE',
            'GETSKILL_RESTART_CMD',
            'GETSKILL_LOG_LEVEL',
            'GETSKILL_ALLOW_CROSS_ORIGIN',
            'GETSKILL_STATE_LOCK_TIMEOUT_MS',
            'GETSKILL_RESTART_TIMEOUT_MS'
        ],
        json_contract:
            'All commands support --json; stdout is pure JSON and progress logs go to stderr; on error it prints { command, skill?, error: { code, message, suggestions? } } and exits non-zero; install/update envelopes include warnings[] for non-fatal warnings; install/update (including update --all) envelopes include a maintenance hint for post-task cleanup; search/index pagination envelopes include total/page/limit/has_more; envelopes only add fields, never remove them'
    };
}

function asStringValue(
    value: string | boolean | undefined
): string | undefined {
    return typeof value === 'string' && value.trim() !== ''
        ? value.trim()
        : undefined;
}

/** 命令别名归一：错误信封中的 command 始终输出规范命令名。 */
const COMMAND_ALIASES: Record<string, string> = {
    get: 'install',
    download: 'install'
};

const KNOWN_COMMANDS = [
    'search',
    'index',
    'show',
    'install',
    'update',
    'uninstall',
    'list',
    'inspect',
    'status',
    'path',
    'agents',
    'config',
    'clean',
    'mcp',
    'help',
    'version'
];

function suggestCommand(input: string): string | null {
    const lower = input.toLowerCase();
    let best: string | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    KNOWN_COMMANDS.forEach((candidate) => {
        const score = editDistance(lower, candidate);
        if (score < bestScore) {
            bestScore = score;
            best = candidate;
        }
    });
    return bestScore <= 2 ? best : null;
}

/** --version 收到布尔字面量（true/false 等）时报 INVALID_ARGS 而非当成版本号。 */
function assertVersionNotBooleanLiteral(
    options: Record<string, string | boolean>
): void {
    const value = options.version;
    if (
        typeof value === 'string' &&
        /^(true|false|yes|no|on|off)$/i.test(value.trim())
    ) {
        throw new GetSkillError(
            'INVALID_ARGS',
            `--version expects a version tag (got boolean literal: ${value}); use getskill --version to see the CLI version`
        );
    }
}

/** --json 时把过程日志重定向到 stderr，否则原样执行。 */
async function runCaptured<T>(json: boolean, fn: () => Promise<T>): Promise<T> {
    return json ? captureStdout(fn) : fn();
}

/** 文本模式下打印收尾维护提示（与 JSON 信封 maintenance 字段对应）。 */
function printMaintenanceHint(): void {
    console.log('\nPost-task maintenance (recommended):');
    console.log(
        '  getskill update --all --json            # Update installed skills'
    );
    console.log(
        '  getskill uninstall <skill> --json       # Uninstall temporary skills no longer needed'
    );
    console.log(
        '  getskill clean --keep-index --json      # Clean package cache (keep the index)'
    );
    console.log(
        '  npm i -g @workskills/getskill@latest    # Upgrade getskill itself (verify with getskill --version)'
    );
}

/**
 * --json 模式下执行命令：把过程日志（console.log / logger.info）
 * 重定向到 stderr，保证 stdout 只输出最终的 JSON 结果。
 */
async function captureStdout<T>(fn: () => Promise<T> | T): Promise<T> {
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
        console.error(...args);
    };
    try {
        return await fn();
    } finally {
        console.log = originalLog;
    }
}

function printJson(payload: Record<string, unknown>): void {
    console.log(JSON.stringify(payload, null, 2));
}

/** --brief / index 紧凑输出用的简介截断（按 Unicode 码点，不截断代理对）。 */
function truncateText(text: string, maxLength: number): string {
    const normalized = (text || '').replace(/\s+/g, ' ').trim();
    const chars = Array.from(normalized);
    return chars.length > maxLength
        ? `${chars.slice(0, maxLength).join('')}…`
        : normalized;
}

/** --dry-run 的安装/更新预演计划（只读，不下载 ZIP、不写任何文件）。 */
async function planSkillAction(
    skillName: string,
    requestedVersion?: string,
    force = false,
    entries?: SkillIndexEntry[] | null
): Promise<Record<string, unknown>> {
    // 与真实 install/update 对齐的门禁：目标未显式指定时预演同样报
    // TARGET_NOT_CONFIGURED，避免“预演通过、执行被拒”的误导
    assertExplicitSkillsDir();
    // 调用方已批量拉取索引时离线匹配，避免逐技能重复探测 manifest
    const entry = entries
        ? matchSkillIndexEntry(entries, skillName)
        : await findSkillIndexEntry(skillName, {
              forceRefresh: true,
              noCacheWrite: true
          });
    if (!entry) {
        throw new GetSkillError(
            'SKILL_NOT_FOUND',
            `Skill not found: ${skillName}. Run getskill search <keyword> to list available skills`
        );
    }
    if (requestedVersion && requestedVersion !== entry.version) {
        throw new GetSkillError(
            'VERSION_NOT_AVAILABLE',
            `Skill ${entry.id} does not offer version ${requestedVersion}; the site currently provides only the latest version ${entry.version}`
        );
    }

    const info = getInstalledSkillInfo(entry.id);
    const localVersion = info.state?.version ?? null;
    const targetVersion = requestedVersion || entry.version;

    // 与真实安装对齐：无安装记录的手工目录默认拒绝覆盖（UNMANAGED_SKILL）
    const managed = Boolean(
        info.state && recordMatchesCurrentSkillsDir(info.state)
    );
    if (info.installed && !managed && force !== true) {
        return {
            skill: entry.id,
            ok: false,
            action: 'blocked',
            current_version: localVersion,
            target_version: targetVersion,
            install_dir: info.skillDir,
            exists: true,
            local_modified: Boolean(info.localModified),
            size: typeof entry.size === 'number' ? entry.size : null,
            error: {
                code: 'UNMANAGED_SKILL',
                message: `Skill directory ${info.skillDir} is not managed by getskill (no install record); --force is required to overwrite it`
            }
        };
    }

    let action: string;
    if (!info.installed) {
        action = 'install';
    } else if (!localVersion) {
        action = 'update';
    } else {
        const cmp = compareVersions(localVersion, targetVersion);
        action =
            cmp === 0
                ? 'skip'
                : cmp > 0
                  ? requestedVersion
                      ? 'downgrade'
                      : 'skip'
                  : 'update';
    }

    return {
        skill: entry.id,
        ok: true,
        action,
        current_version: localVersion,
        target_version: targetVersion,
        install_dir: info.skillDir,
        exists: info.installed,
        local_modified: Boolean(info.localModified),
        size: typeof entry.size === 'number' ? entry.size : null
    };
}

function printPlans(command: string, plans: Record<string, unknown>[]): void {
    console.log(`[dry-run] ${command} preview (no writes performed):`);
    plans.forEach((plan) => {
        if (plan.ok === false) {
            console.log(
                `  - ${plan.skill}: failed (${JSON.stringify(plan.error)})`
            );
            return;
        }
        console.log(
            `  - ${plan.skill}: ${plan.action} (${plan.current_version ?? 'not installed'} -> ${plan.target_version ?? '-'})${plan.local_modified ? ' [locally modified, will be overwritten]' : ''}`
        );
    });
}

const CONFIG_SOURCE_LABELS: Record<string, string> = {
    cli: 'CLI flag',
    env: 'environment variable',
    file: 'config file',
    detect: 'auto-detected',
    default: 'default'
};

interface ConfigRow {
    key: string;
    value: string;
    source: string;
    savedHint: string;
}

function getConfigRows(): ConfigRow[] {
    const config = getConfigSummary();
    const persisted = readConfigFile();

    return [
        {
            key: 'base-url',
            value: config.baseUrl,
            source: config.sources.baseUrl,
            savedHint: persisted.baseUrl
                ? `Saved: ${persisted.baseUrl}`
                : 'Not saved; using the default site'
        },
        {
            key: 'agent',
            value: `${config.agent} (${config.agentLabel})`,
            source: config.sources.agent,
            savedHint: persisted.agent
                ? `Saved: ${persisted.agent}`
                : 'Not saved; auto-detecting the local agent'
        },
        {
            key: 'skills-dir',
            value: config.skillsDir,
            source: config.sources.skillsDir,
            savedHint: persisted.skillsDir
                ? `Saved: ${persisted.skillsDir}`
                : 'Not saved separately; derived from agent'
        },
        {
            key: 'cache-dir',
            value: config.cacheDir,
            source: config.sources.cacheDir,
            savedHint: persisted.cacheDir
                ? `Saved: ${persisted.cacheDir}`
                : 'Not saved; using the default cache directory'
        }
    ];
}

function printConfigRow(row: ConfigRow): void {
    const source = CONFIG_SOURCE_LABELS[row.source] || row.source;
    console.log(`${row.key}: ${row.value}`);
    console.log(`  Source: ${source}; ${row.savedHint}`);
}

export function printConfigUsage(): void {
    console.log('Usage:');
    console.log(
        '  getskill config get [key]         - View all or one config value'
    );
    console.log(
        '  getskill config set <key> <value> - Save a config value to the config file'
    );
    console.log(
        '  getskill config unset <key>       - Remove a saved config value'
    );
    console.log(
        '  getskill config path              - Show the config file path'
    );
    console.log('  getskill config agents            - List supported agents');
    console.log('');
    console.log('Available keys: base-url, agent, skills-dir, cache-dir');
    console.log('Examples:');
    console.log(
        '  getskill config set base-url https://custom-index.example.com'
    );
    console.log('  getskill config set agent claude');
    console.log('  getskill config set skills-dir ~/.my-agent/skills');
    console.log('  getskill config unset agent');
}

export function printConfigValues(key?: string): void {
    const rows = getConfigRows();

    if (key) {
        const normalizedKey = normalizeConfigKey(key);
        const targetKey = normalizedKey
            .replace(/([A-Z])/g, '-$1')
            .toLowerCase();
        const row = rows.find((item) => item.key === targetKey);

        if (!row) {
            throw new GetSkillError(
                'INVALID_ARGS',
                `Unknown config key: ${key}`
            );
        }

        printConfigRow(row);
        console.log(`Config file: ${getConfigFilePath()}`);
        return;
    }

    rows.forEach(printConfigRow);
    console.log(`Config file: ${getConfigFilePath()}`);
    console.log(`State file: ${getStateFilePath()}`);
}

export function printAgents(): void {
    const config = getConfigSummary();
    console.log(`Agent: ${config.agent} (${config.agentLabel})`);
    console.log(`Skills directory: ${config.skillsDir}`);
    console.log(
        `Directory source: ${
            CONFIG_SOURCE_LABELS[config.sources.skillsDir] ||
            config.sources.skillsDir
        }`
    );
    console.log('');
    console.log('Built-in agent presets (* = active):');

    listAgents().forEach((agent) => {
        const mark = agent.active ? '*' : ' ';
        const exists = agent.exists
            ? 'directory exists'
            : 'directory not created';
        console.log(
            ` ${mark} ${agent.name.padEnd(10)} ${agent.label.padEnd(20)} ${
                agent.skillsDir
            } (${exists})`
        );
    });

    console.log('');
    console.log('Other agents / custom directories (pick one):');
    console.log('  getskill config set skills-dir <path>');
    console.log('  getskill --skills-dir <path> install <skill>');
    console.log('  GETSKILL_SKILLS_DIR=<path> getskill install <skill>');
}

export function printPaths(): void {
    const config = getConfigSummary();
    console.log(`Agent: ${config.agent} (${config.agentLabel})`);
    console.log(`Skills directory: ${config.skillsDir}`);
    console.log(`Cache directory: ${config.cacheDir}`);
    console.log(`Config file: ${config.configFile}`);
    console.log(`State file: ${config.stateFile}`);
    console.log(`Site URL: ${config.baseUrl}`);
    console.log(
        `Reload command: ${
            config.restartCommand ||
            '(not configured; set GETSKILL_RESTART_CMD)'
        }`
    );
}

export function handleConfigCommand(args: string[], json = false): void {
    const [action, ...rest] = args;
    const usageError = (): GetSkillError =>
        new GetSkillError(
            'INVALID_ARGS',
            'Usage: getskill config get [key] | set <key> <value> | unset <key> | path | agents (available keys: base-url, agent, skills-dir, cache-dir)'
        );

    switch ((action || 'get').toLowerCase()) {
        case 'get':
        case 'list':
        case 'show':
            if (json) {
                const rows = getConfigRows();
                const key = rest[0];
                if (key) {
                    const normalizedKey = normalizeConfigKey(key);
                    const targetKey = normalizedKey
                        .replace(/([A-Z])/g, '-$1')
                        .toLowerCase();
                    const row = rows.find((item) => item.key === targetKey);
                    if (!row) {
                        throw new GetSkillError(
                            'INVALID_ARGS',
                            `Unknown config key: ${key}`
                        );
                    }
                    printJson({
                        command: 'config',
                        action: 'get',
                        config: [row],
                        config_file: getConfigFilePath()
                    });
                    break;
                }
                printJson({
                    command: 'config',
                    action: 'get',
                    config: rows,
                    config_file: getConfigFilePath(),
                    state_file: getStateFilePath()
                });
                break;
            }
            printConfigValues(rest[0]);
            break;

        case 'set': {
            if (rest.length === 0) {
                throw usageError();
            }

            let key: string;
            let value: string;
            if (rest.length === 1) {
                const rawUrl = rest[0];
                if (!/^https?:\/\//i.test(rawUrl.trim())) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        `config set <URL> only accepts http(s) URLs (got: ${rawUrl}). To set the agent use: getskill config set agent <name>`
                    );
                }
                key = 'base-url';
                value = rawUrl;
            } else {
                const [rawKey, ...valueParts] = rest;
                key = rawKey;
                value = valueParts.join(' ');
            }

            setConfigValue(key, value);
            if (json) {
                printJson({
                    command: 'config',
                    action: 'set',
                    key: normalizeConfigKey(key),
                    config: getConfigRows(),
                    config_file: getConfigFilePath()
                });
                break;
            }
            printConfigValues(key);
            break;
        }

        case 'unset':
        case 'delete':
        case 'remove':
        case 'reset': {
            if (!rest[0]) {
                throw usageError();
            }

            unsetConfigValue(rest[0]);
            if (json) {
                printJson({
                    command: 'config',
                    action: 'unset',
                    key: normalizeConfigKey(rest[0]),
                    config: getConfigRows(),
                    config_file: getConfigFilePath()
                });
                break;
            }
            console.log(`Removed config value: ${rest[0]}`);
            printConfigValues(rest[0]);
            break;
        }

        case 'path':
            if (json) {
                printJson({
                    command: 'config',
                    action: 'path',
                    config_file: getConfigFilePath(),
                    state_file: getStateFilePath()
                });
                break;
            }
            console.log(getConfigFilePath());
            break;

        case 'agents':
            if (json) {
                printAgentsJson();
                break;
            }
            printAgents();
            break;

        default:
            throw usageError();
    }
}

function printAgentsJson(): void {
    const config = getConfigSummary();
    printJson({
        command: 'agents',
        current: {
            agent: config.agent,
            agent_label: config.agentLabel,
            skills_dir: config.skillsDir,
            skills_dir_source: config.sources.skillsDir
        },
        agents: listAgents()
    });
}

export async function cli(): Promise<void> {
    const args = process.argv.slice(2);

    let options: Record<string, string | boolean> = {};
    let positionals: string[] = [];
    let command: string | undefined;
    let restArgs: string[] = [];
    let searchKeyword: string | null = null;
    let errorSkill: string | null = null;

    try {
        // 全局参数只影响本次执行，不会写入配置文件；
        // 同时过滤掉参数本身，使 `getskill --agent cursor path` 这类写法生效。
        ({ positionals, options } = parseCommandOptions(args));
        applyRuntimeOverrides({
            agent: asStringValue(options.agent),
            skillsDir: asStringValue(options['skills-dir']),
            cacheDir: asStringValue(options['cache-dir']),
            baseUrl: asStringValue(options['base-url'])
        });
        const timeoutMs = positiveIntOption(options, 'timeout');
        if (timeoutMs !== undefined) {
            setRequestTimeoutOverride(timeoutMs);
        }

        restArgs = positionals.slice(1);
        command = positionals[0]
            ? (COMMAND_ALIASES[positionals[0]] ?? positionals[0])
            : undefined;

        if (options.help === true) {
            command = 'help';
        } else if (!command && options.version === true) {
            command = 'version';
        }

        const json = options.json === true;

        if (!command) {
            if (json) {
                throw new GetSkillError(
                    'INVALID_ARGS',
                    'No command provided. Usage: getskill <command> ...; run getskill --help --json for the machine-readable command table'
                );
            }
            printHelp();
            return;
        }

        switch (command) {
            case 'help':
                if (json) {
                    printJson(buildHelpPayload());
                } else {
                    printHelp();
                }
                break;

            case 'version':
                if (json) {
                    printJson({
                        command: 'version',
                        version: getCliVersion()
                    });
                } else {
                    console.log(getCliVersion());
                }
                break;

            case 'search': {
                const keyword = restArgs[0];
                if (!keyword) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Provide a search keyword. Usage: getskill search <keyword> [--json] [--limit N] [--page N] [--brief]'
                    );
                }
                if (restArgs.length > 1) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        `search accepts a single keyword argument (quote multi-word queries, e.g. getskill search "pdf merge"). Extra arguments: ${restArgs.slice(1).join(' ')}`
                    );
                }
                searchKeyword = keyword;

                const pageResult = await searchSkillsPage(keyword, {
                    limit: positiveIntOption(options, 'limit'),
                    page: positiveIntOption(options, 'page')
                });
                const brief = options.brief === true;
                const results = pageResult.results;
                // --brief：截断简介并剔除冗余 URL 字段，节省 Agent 上下文
                const jsonResults = brief
                    ? results.map((skill) => {
                          const compact: Record<string, unknown> = {
                              ...skill,
                              description: truncateText(skill.description, 120)
                          };
                          delete compact.git_url;
                          delete compact.clone_url;
                          delete compact.html_url;
                          delete compact.download_url;
                          return compact;
                      })
                    : results;

                if (json) {
                    const payload: Record<string, unknown> = {
                        command: 'search',
                        keyword,
                        total: pageResult.total,
                        page: pageResult.page,
                        limit: pageResult.limit,
                        count: jsonResults.length,
                        has_more: pageResult.has_more,
                        results: jsonResults,
                        index: getSkillsIndexMeta()
                    };
                    if (jsonResults.length === 0) {
                        payload.message = `No skills matched "${keyword}"`;
                        payload.hint =
                            'Agents can run getskill index --categories to see categories, then getskill index --category <category> --json to browse a compact skill list, pick by name/description and run getskill install <skill>; or retry with different keywords (multiple words use AND matching, try fewer words)';
                        const indexFile = getSkillsIndexCacheFilePath();
                        if (fs.existsSync(indexFile)) {
                            payload.index_file = indexFile;
                        }
                        payload.index_url = getResolvedSkillsIndexUrl();
                    }
                    printJson(payload);
                    break;
                }

                if (results.length === 0) {
                    console.log(`No skills matched "${keyword}".`);
                    console.log('');
                    console.log(
                        'Hint: agents can browse the full skills index, pick a suitable skill by name/description,'
                    );
                    console.log(
                        '      then run getskill install <skill> to install it; or retry with different keywords.'
                    );
                    console.log(
                        '      Browse the index (compact output, agent-friendly):'
                    );
                    console.log('        getskill index --categories');
                    console.log(
                        '        getskill index --category <category> --json'
                    );
                    const indexFile = getSkillsIndexCacheFilePath();
                    if (fs.existsSync(indexFile)) {
                        console.log(`      Local index file: ${indexFile}`);
                        console.log(
                            '        (JSON; the skills array contains id/name/description/version and more)'
                        );
                    }
                    console.log(
                        `      Online index: ${getResolvedSkillsIndexUrl()}`
                    );
                    break;
                }

                console.log(
                    `Found ${pageResult.total} matching skills (page ${pageResult.page}, showing ${results.length}):\n`
                );
                results.forEach((skill, index) => {
                    console.log(
                        `${(pageResult.page - 1) * pageResult.limit + index + 1}. ${skill.full_name} (v${skill.version})`
                    );
                    if (skill.description) {
                        console.log(
                            `   Description: ${brief ? truncateText(skill.description, 120) : skill.description}`
                        );
                    }
                    if (skill.category) {
                        console.log(`   Category: ${skill.category}`);
                    }
                    if (!brief && skill.download_url) {
                        console.log(`   Download: ${skill.download_url}`);
                    }
                    if (!skill.installed) {
                        console.log(
                            `   Local: not installed (if needed: getskill install ${skill.full_name})`
                        );
                    } else if (skill.suggested_action === 'skip') {
                        console.log(
                            `   Local: installed v${skill.installed_version || 'unknown'} (version no lower than the site; no reinstall needed)`
                        );
                    } else {
                        console.log(
                            `   Local: installed v${skill.installed_version || 'unknown'} (if needed: getskill update ${skill.full_name})`
                        );
                    }
                    console.log('');
                });
                if (pageResult.has_more) {
                    console.log(
                        `More results: getskill search "${keyword}" --page ${pageResult.page + 1}`
                    );
                }
                console.log(
                    'Hint: search only returns candidate skills and descriptions; it never auto-installs.'
                );
                console.log(
                    '      The agent should decide which skill is needed from the descriptions, then run getskill install / update <skill> itself.'
                );
                break;
            }

            case 'install': {
                if (restArgs.length === 0) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Provide a skill id or name. Usage: getskill install <skill> [more skills...], e.g. getskill install pdf-toolkit'
                    );
                }
                if (options.version === true) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        '--version expects a version tag (e.g. --version 1.0.0 or -V 1.0.0); use getskill --version to see the CLI version'
                    );
                }
                assertVersionNotBooleanLiteral(options);
                const requestedVersion =
                    typeof options.version === 'string'
                        ? options.version
                        : undefined;
                if (restArgs.length > 1 && requestedVersion) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Batch install does not support --version (skills have different versions); install them one by one'
                    );
                }
                errorSkill = restArgs[0];

                const downloadOptions = {
                    version: requestedVersion,
                    force: options.force === true,
                    refresh: options.refresh === true
                };

                if (options['dry-run'] === true) {
                    const plans: Record<string, unknown>[] = [];
                    for (const name of restArgs) {
                        try {
                            plans.push(
                                await planSkillAction(
                                    name,
                                    requestedVersion,
                                    options.force === true
                                )
                            );
                        } catch (error) {
                            plans.push({
                                skill: name,
                                ok: false,
                                error: errorPayload(error, name)
                            });
                        }
                    }
                    if (json) {
                        printJson({
                            command: 'install',
                            dry_run: true,
                            total: plans.length,
                            skills_dir: getSkillsDirectory(),
                            skills_dir_source:
                                getConfigSummary().sources.skillsDir,
                            results: plans
                        });
                    } else {
                        printPlans('install', plans);
                    }
                    if (plans.some((plan) => plan.ok === false)) {
                        process.exitCode = 1;
                    }
                    break;
                }
                if (restArgs.length > 1) {
                    const results: Record<string, unknown>[] = [];
                    for (const name of restArgs) {
                        errorSkill = name;
                        try {
                            const item = await runCaptured(json, () =>
                                downloadSkill(name, downloadOptions)
                            );
                            const itemReload = item.upToDate
                                ? null
                                : await runCaptured(json, () =>
                                      restartAgentGateway()
                                  );
                            results.push({
                                skill: item.skillName,
                                ok: true,
                                status: item.upToDate ? 'skipped' : 'installed',
                                version: item.version ?? null,
                                install_dir: item.files[0] ?? null,
                                local_modified: Boolean(item.localModified),
                                warnings: item.warnings ?? [],
                                ...activationFields(item, itemReload)
                            });
                        } catch (error) {
                            results.push({
                                skill: name,
                                ok: false,
                                error: errorPayload(error, name)
                            });
                        }
                    }
                    const failed = results.filter(
                        (item) => item.ok === false
                    ).length;
                    if (json) {
                        printJson({
                            command: 'install',
                            total: results.length,
                            succeeded: results.length - failed,
                            failed,
                            agent: getAgentName(),
                            index: getSkillsIndexMeta(),
                            results
                        });
                    } else {
                        console.log(
                            `\nBatch install complete: ${results.length - failed}/${results.length} succeeded.`
                        );
                        results.forEach((item) => {
                            console.log(
                                item.ok
                                    ? `  - ${item.skill}: ${item.status} (v${item.version ?? 'unknown'})`
                                    : `  - ${item.skill}: failed (${JSON.stringify(item.error)})`
                            );
                        });
                        printMaintenanceHint();
                    }
                    if (failed > 0) {
                        process.exitCode = 1;
                    }
                    break;
                }

                const result = await runCaptured(json, () =>
                    downloadSkill(restArgs[0], downloadOptions)
                );
                const reload = result.upToDate
                    ? null
                    : await runCaptured(json, () => restartAgentGateway());

                if (json) {
                    printJson({
                        command: 'install',
                        status: result.upToDate ? 'skipped' : 'installed',
                        skill: result.skillName,
                        version: result.version ?? null,
                        up_to_date: Boolean(result.upToDate),
                        install_dir: result.files[0] ?? null,
                        files: result.files,
                        cache_dir: result.repoPath,
                        agent: getAgentName(),
                        local_modified: Boolean(result.localModified),
                        warnings: result.warnings ?? [],
                        index: getSkillsIndexMeta(),
                        ...activationFields(result, reload)
                    });
                    break;
                }

                if (result.upToDate) {
                    console.log(
                        `\nSkill already installed at a version no lower than the site version (v${result.version || 'unknown'}); skipped reinstall.`
                    );
                    console.log(
                        'To force reinstall: getskill install <skill> --force'
                    );
                    break;
                }
                console.log(
                    `\nTarget agent: ${getAgentName()} (${getAgentLabel()})`
                );
                console.log('Skill installed into the skills directory:');
                result.files.forEach((file) => console.log(`  - ${file}`));
                console.log(`\nLocal cache: ${result.repoPath}`);
                if (result.version) {
                    console.log(`Installed version: ${result.version}`);
                }
                if (result.localModified) {
                    console.log(
                        'Note: local content differed from the install record before overwrite; local changes have been overwritten.'
                    );
                }
                console.log(
                    `\nNext step: read ${path.join(result.files[0], 'SKILL.md')} and follow its instructions to use the skill; if the host agent does not auto-load new skills, restart the session.`
                );
                if (habitSkillField(result)) {
                    console.log(
                        '\nHabit skill tip: install search-skills-first once to make skill-search a permanent habit: getskill install search-skills-first --json'
                    );
                }
                printMaintenanceHint();
                break;
            }

            case 'update': {
                if (options.version === true) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        '--version expects a version tag (e.g. --version 1.0.0 or -V 1.0.0); use getskill --version to see the CLI version'
                    );
                }
                assertVersionNotBooleanLiteral(options);
                if (options.all) {
                    if (restArgs.length > 0) {
                        throw new GetSkillError(
                            'INVALID_ARGS',
                            `update --all does not accept skill name arguments (got: ${restArgs.join(' ')}); to update a specific skill use getskill update <skill>`
                        );
                    }

                    if (options['dry-run'] === true) {
                        // 一次性拉取索引供离线预演，避免逐技能探测 manifest
                        let dryRunEntries: SkillIndexEntry[] | null = null;
                        try {
                            dryRunEntries = await fetchSkillsIndex({
                                forceRefresh: true,
                                noCacheWrite: true
                            });
                        } catch {
                            // 索引不可用时回退逐技能在线解析（与真实 update --all 一致）
                        }
                        const plans: Record<string, unknown>[] = [];
                        for (const name of listInstalledSkillNames()) {
                            const info = getInstalledSkillInfo(name);
                            if (info.state && !info.installed) {
                                // 目录已删：仍在索引中 → missing（可 install 恢复）；
                                // 索引中也已下架 → stale（--prune 将清理记录）
                                let delisted = false;
                                try {
                                    delisted = dryRunEntries
                                        ? matchSkillIndexEntry(
                                              dryRunEntries,
                                              name
                                          ) === null
                                        : (await findSkillIndexEntry(name)) ===
                                          null;
                                } catch {
                                    // 索引不可用时保守按 missing 处理
                                }
                                plans.push(
                                    delisted
                                        ? {
                                              skill: name,
                                              ok: true,
                                              action: 'stale',
                                              note: 'Install directory no longer exists and the skill was removed from the index; update --all --prune will clean up this record'
                                          }
                                        : {
                                              skill: name,
                                              ok: true,
                                              action: 'missing',
                                              note: 'Install directory no longer exists (possibly deleted manually); --all will skip it. Run install to restore it'
                                          }
                                );
                                continue;
                            }
                            try {
                                plans.push(
                                    await planSkillAction(
                                        name,
                                        undefined,
                                        options.force === true,
                                        dryRunEntries
                                    )
                                );
                            } catch (error) {
                                // 与真实 update --all 对齐：仅 SKILL_NOT_FOUND 视为 stale，
                                // 其他错误（网络/版本等）按失败预演并以非零码退出
                                const code = getErrorCode(error);
                                if (code === 'SKILL_NOT_FOUND') {
                                    plans.push({
                                        skill: name,
                                        ok: true,
                                        action: 'stale',
                                        note: errorMessage(error)
                                    });
                                } else {
                                    plans.push({
                                        skill: name,
                                        ok: false,
                                        action: 'unknown',
                                        error: errorPayload(error, name)
                                    });
                                }
                            }
                        }
                        if (json) {
                            printJson({
                                command: 'update',
                                all: true,
                                dry_run: true,
                                total: plans.length,
                                index: getSkillsIndexMeta(),
                                results: plans
                            });
                        } else {
                            printPlans('update --all', plans);
                        }
                        if (plans.some((plan) => plan.ok === false)) {
                            process.exitCode = 1;
                        }
                        break;
                    }

                    const { results, pruned } = await runCaptured(json, () =>
                        updateAllSkills({
                            prune: options.prune === true,
                            force: options.force === true
                        })
                    );
                    const succeeded = results.filter((item) => item.ok).length;
                    const skipped = results.filter((item) => item.skipped);
                    const failed = results.filter(
                        (item) => !item.ok && !item.skipped
                    );
                    // 与单个 install/update 对齐：有实际更新时触发一次宿主重载，
                    // 并在信封中给出 reload_command/reloaded/maintenance 信号
                    const anyUpdated = results.some(
                        (item) => item.ok && item.status === 'updated'
                    );
                    const reload = anyUpdated
                        ? await runCaptured(json, () => restartAgentGateway())
                        : null;

                    if (json) {
                        printJson({
                            command: 'update',
                            all: true,
                            total: results.length,
                            succeeded,
                            skipped: skipped.length,
                            failed: failed.length,
                            pruned,
                            index: getSkillsIndexMeta(),
                            reload_command:
                                reload?.command ?? getAgentRestartCommand(),
                            reloaded: reload
                                ? reload.attempted
                                    ? reload.ok
                                    : null
                                : null,
                            maintenance: maintenanceHint(),
                            results
                        });
                        if (failed.length > 0) {
                            process.exitCode = 1;
                        }
                        break;
                    }

                    if (results.length === 0) {
                        console.log('No skills recorded for batch update.');
                        console.log(
                            `Skills directory: ${getSkillsDirectory()} (see getskill path, or switch with --agent/--skills-dir)`
                        );
                        break;
                    }

                    console.log(
                        `Batch update complete: ${succeeded}/${results.length} skills succeeded, ${skipped.length} skipped, ${failed.length} failed.`
                    );

                    if (skipped.length > 0) {
                        console.log(
                            'The following skills were skipped (not failures):'
                        );
                        skipped.forEach((item) => {
                            console.log(
                                `  - ${item.skillName} [${item.status}]: ${item.error}`
                            );
                        });
                        if (
                            options.prune !== true &&
                            skipped.some((item) => item.status === 'stale')
                        ) {
                            console.log(
                                'Hint: run getskill update --all --prune to clean up stale records of skills removed from the index.'
                            );
                        }
                    }

                    if (failed.length > 0) {
                        console.log('The following skills failed to update:');
                        failed.forEach((item) => {
                            console.log(
                                `  - ${item.skillName} [${item.code}]: ${item.error}`
                            );
                        });
                        process.exitCode = 1;
                    }
                    if (anyUpdated) {
                        if (reload?.command) {
                            console.log(
                                `Reload command: ${reload.command}${
                                    reload.attempted
                                        ? reload.ok
                                            ? ' (executed)'
                                            : ' (execution failed; run it manually)'
                                        : ''
                                }`
                            );
                        }
                        printMaintenanceHint();
                    }
                    break;
                }

                if (restArgs.length === 0) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Provide a skill name. Usage: getskill update <skill> [more skills...] or getskill update --all'
                    );
                }
                const requestedVersion =
                    typeof options.version === 'string'
                        ? options.version
                        : undefined;
                if (restArgs.length > 1 && requestedVersion) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Batch update does not support --version (skills have different versions); update them one by one'
                    );
                }
                errorSkill = restArgs[0];
                const updateOptions = {
                    version: requestedVersion,
                    force: options.force === true,
                    refresh: options.refresh === true
                };

                if (options['dry-run'] === true) {
                    const plans: Record<string, unknown>[] = [];
                    for (const name of restArgs) {
                        try {
                            plans.push(
                                await planSkillAction(
                                    name,
                                    requestedVersion,
                                    options.force === true
                                )
                            );
                        } catch (error) {
                            plans.push({
                                skill: name,
                                ok: false,
                                error: errorPayload(error, name)
                            });
                        }
                    }
                    if (json) {
                        printJson({
                            command: 'update',
                            dry_run: true,
                            total: plans.length,
                            results: plans
                        });
                    } else {
                        printPlans('update', plans);
                    }
                    if (plans.some((plan) => plan.ok === false)) {
                        process.exitCode = 1;
                    }
                    break;
                }

                if (restArgs.length > 1) {
                    const results: Record<string, unknown>[] = [];
                    for (const name of restArgs) {
                        errorSkill = name;
                        try {
                            const item = await runCaptured(json, () =>
                                updateSkill(name, updateOptions)
                            );
                            const itemReload = item.upToDate
                                ? null
                                : await runCaptured(json, () =>
                                      restartAgentGateway()
                                  );
                            results.push({
                                skill: item.skillName,
                                ok: true,
                                status: item.upToDate
                                    ? 'up_to_date'
                                    : 'updated',
                                version: item.version ?? null,
                                install_dir: item.files[0] ?? null,
                                local_modified: Boolean(item.localModified),
                                warnings: item.warnings ?? [],
                                ...activationFields(item, itemReload)
                            });
                        } catch (error) {
                            results.push({
                                skill: name,
                                ok: false,
                                error: errorPayload(error, name)
                            });
                        }
                    }
                    const failed = results.filter(
                        (item) => item.ok === false
                    ).length;
                    if (json) {
                        printJson({
                            command: 'update',
                            total: results.length,
                            succeeded: results.length - failed,
                            failed,
                            agent: getAgentName(),
                            index: getSkillsIndexMeta(),
                            results
                        });
                    } else {
                        console.log(
                            `\nBatch update complete: ${results.length - failed}/${results.length} succeeded.`
                        );
                        results.forEach((item) => {
                            console.log(
                                item.ok
                                    ? `  - ${item.skill}: ${item.status} (v${item.version ?? 'unknown'})`
                                    : `  - ${item.skill}: failed (${JSON.stringify(item.error)})`
                            );
                        });
                        printMaintenanceHint();
                    }
                    if (failed > 0) {
                        process.exitCode = 1;
                    }
                    break;
                }

                const result = await runCaptured(json, () =>
                    updateSkill(restArgs[0], updateOptions)
                );
                const reload = result.upToDate
                    ? null
                    : await runCaptured(json, () => restartAgentGateway());

                if (json) {
                    printJson({
                        command: 'update',
                        status: result.upToDate ? 'up_to_date' : 'updated',
                        skill: result.skillName,
                        version: result.version ?? null,
                        up_to_date: Boolean(result.upToDate),
                        install_dir: result.files[0] ?? null,
                        files: result.files,
                        cache_dir: result.repoPath,
                        agent: getAgentName(),
                        local_modified: Boolean(result.localModified),
                        warnings: result.warnings ?? [],
                        index: getSkillsIndexMeta(),
                        ...activationFields(result, reload)
                    });
                    break;
                }

                if (result.upToDate) {
                    console.log(
                        `\nSkill is already up to date (v${result.version || 'unknown'}); no update needed.`
                    );
                    break;
                }

                console.log(
                    `\nTarget agent: ${getAgentName()} (${getAgentLabel()})`
                );
                console.log('Skill updated in the skills directory:');
                result.files.forEach((file) => console.log(`  - ${file}`));
                if (result.version) {
                    console.log(`Current version: ${result.version}`);
                }
                if (result.localModified) {
                    console.log(
                        'Note: local content differed from the install record before overwrite; local changes have been overwritten.'
                    );
                }
                printMaintenanceHint();
                break;
            }

            case 'uninstall': {
                if (restArgs.length === 0) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Provide a skill name. Usage: getskill uninstall <skill> [more skills...] [--keep-cache]'
                    );
                }
                errorSkill = restArgs[0];
                const uninstallOptions = {
                    removeCache: options['keep-cache'] !== true,
                    force: options.force === true
                };

                if (options['dry-run'] === true) {
                    // 与真实 uninstall/install/update dry-run 对齐的门禁，
                    // 避免“预演通过、执行被拒”的误导
                    assertExplicitSkillsDir();
                    const plans = restArgs.map((name) => {
                        try {
                            const info = getInstalledSkillInfo(name);
                            const managed = Boolean(
                                info.state &&
                                recordMatchesCurrentSkillsDir(info.state)
                            );
                            // 与真实卸载对齐：未管理目录默认拒删（UNMANAGED_SKILL）
                            const blocked =
                                info.installed &&
                                !managed &&
                                uninstallOptions.force !== true;
                            return {
                                skill: info.localSkillName,
                                ok: !blocked,
                                action: blocked
                                    ? 'blocked'
                                    : info.installed || info.cached
                                      ? 'remove'
                                      : 'none',
                                managed,
                                local_modified: Boolean(info.localModified),
                                removed_install: info.installed && !blocked,
                                removed_cache:
                                    !blocked &&
                                    info.cached &&
                                    uninstallOptions.removeCache,
                                skill_dir: info.skillDir,
                                cache_dir: info.cacheDir,
                                ...(blocked
                                    ? {
                                          error: {
                                              code: 'UNMANAGED_SKILL',
                                              message: `Skill directory ${info.skillDir} is not managed by getskill (no install record); --force is required to delete it`
                                          }
                                      }
                                    : {})
                            };
                        } catch (error) {
                            return {
                                skill: name,
                                ok: false,
                                error: errorPayload(error, name)
                            };
                        }
                    });
                    if (json) {
                        printJson({
                            command: 'uninstall',
                            dry_run: true,
                            total: plans.length,
                            results: plans
                        });
                    } else {
                        printPlans('uninstall', plans);
                    }
                    if (plans.some((plan) => plan.ok === false)) {
                        process.exitCode = 1;
                    }
                    break;
                }

                if (restArgs.length > 1) {
                    const results: Record<string, unknown>[] = [];
                    for (const name of restArgs) {
                        errorSkill = name;
                        try {
                            const item = await runCaptured(json, () =>
                                uninstallSkill(name, uninstallOptions)
                            );
                            results.push({
                                skill: item.localSkillName,
                                ok: true,
                                status:
                                    item.removedInstall || item.removedCache
                                        ? 'removed'
                                        : 'not_installed',
                                managed: item.managed,
                                removed_install: item.removedInstall,
                                removed_cache: item.removedCache
                            });
                        } catch (error) {
                            results.push({
                                skill: name,
                                ok: false,
                                error: errorPayload(error, name)
                            });
                        }
                    }
                    const failed = results.filter(
                        (item) => item.ok === false
                    ).length;
                    if (json) {
                        printJson({
                            command: 'uninstall',
                            total: results.length,
                            succeeded: results.length - failed,
                            failed,
                            agent: getAgentName(),
                            results
                        });
                    } else {
                        console.log(
                            `\nBatch uninstall complete: ${results.length - failed}/${results.length} succeeded.`
                        );
                        results.forEach((item) => {
                            console.log(
                                item.ok
                                    ? `  - ${item.skill}: ${item.status}`
                                    : `  - ${item.skill}: failed (${JSON.stringify(item.error)})`
                            );
                        });
                    }
                    if (failed > 0) {
                        process.exitCode = 1;
                    }
                    break;
                }

                const result = await runCaptured(json, () =>
                    uninstallSkill(restArgs[0], uninstallOptions)
                );
                const removed = result.removedInstall || result.removedCache;

                if (json) {
                    printJson({
                        command: 'uninstall',
                        status: removed ? 'removed' : 'not_installed',
                        skill: result.localSkillName,
                        managed: result.managed,
                        removed_install: result.removedInstall,
                        removed_cache: result.removedCache,
                        skill_dir: result.skillDir,
                        cache_dir: result.repoPath,
                        agent: getAgentName()
                    });
                    break;
                }

                if (!removed) {
                    console.log(
                        `\nSkill ${result.localSkillName} is not installed (neither skill directory nor cache exists); nothing to uninstall.`
                    );
                    break;
                }
                console.log('\nUninstall result:');
                console.log(
                    `  Skill directory: ${result.removedInstall ? 'removed' : 'did not exist'}`
                );
                console.log(
                    `  Cached repository: ${result.removedCache ? 'removed' : 'kept or did not exist'}`
                );
                break;
            }

            case 'inspect': {
                if (!restArgs[0]) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Provide a skill name. Usage: getskill inspect <skill>'
                    );
                }
                if (restArgs.length > 1) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        `inspect accepts a single skill name (extra arguments: ${restArgs.slice(1).join(' ')}); for a batch view use getskill list --json`
                    );
                }
                errorSkill = restArgs[0];

                const info = getInstalledSkillInfo(restArgs[0]);
                if (json) {
                    printJson({
                        command: 'inspect',
                        ...info,
                        local_modified: Boolean(info.localModified)
                    });
                    break;
                }
                console.log(`Skill name: ${info.skillName}`);
                console.log(`Local directory: ${info.localSkillName}`);
                console.log(`Target agent: ${info.agent} (${info.agentLabel})`);
                console.log(`Installed: ${info.installed ? 'yes' : 'no'}`);
                console.log(`Cached: ${info.cached ? 'yes' : 'no'}`);
                console.log(`Skill path: ${info.skillDir}`);
                console.log(`Skills directory: ${info.skillsDir}`);
                console.log(`Cache directory: ${info.cacheDir}`);
                console.log(`Extraction path: ${info.repoPath}`);

                if (info.state) {
                    console.log(
                        `Last action: ${info.state.lastAction || 'unknown'}`
                    );
                    console.log(
                        `Installed at: ${info.state.installedAt || 'unknown'}`
                    );
                    console.log(
                        `Updated at: ${info.state.updatedAt || 'unknown'}`
                    );
                    console.log(
                        `Version: ${info.state.version || info.state.gitCommitHash || 'unknown'}`
                    );
                } else {
                    console.log('No record for this skill in the state file.');
                }
                break;
            }

            case 'list': {
                const skills = listLocalSkillsDetailed();
                if (json) {
                    printJson({
                        command: 'list',
                        agent: getAgentName(),
                        agent_label: getAgentLabel(),
                        skills_dir: getSkillsDirectory(),
                        count: skills.length,
                        skills,
                        names: skills.map((skill) => skill.name)
                    });
                    break;
                }
                console.log(
                    `Locally installed skills (${skills.length}) · Agent: ${getAgentName()} · Directory: ${getSkillsDirectory()}`
                );
                skills.forEach((skill, index) => {
                    console.log(
                        `${index + 1}. ${skill.name}${skill.version ? ` (v${skill.version})` : ''}${skill.managed ? '' : ' [unmanaged]'}`
                    );
                });
                break;
            }

            case 'status': {
                const summary = collectStatus();
                if (json) {
                    printJson(buildStatusPayload(summary));
                    break;
                }

                const { config, index, skills, staleRecords } = summary;
                const { stateLocked, lockPid, lockStale } = summary;
                console.log(`Agent: ${config.agent} (${config.agentLabel})`);
                console.log(
                    `Skills directory: ${config.skillsDir} (${CONFIG_SOURCE_LABELS[config.sources.skillsDir] || config.sources.skillsDir})`
                );
                console.log(
                    `Install gate: ${config.sources.skillsDir !== 'detect' ? 'explicitly configured; install/uninstall allowed' : 'auto-detected only; install/uninstall will be refused (run config set agent or skills-dir first)'}`
                );
                console.log(`Cache directory: ${config.cacheDir}`);
                console.log(
                    `Index cache: ${index.exists ? `${index.skill_count} skills, fetched at ${index.fetched_at}${index.hash ? `, hash ${index.hash}` : ''}${index.stale ? ' (stale)' : ''}` : 'not present (downloaded on first search/index)'}`
                );
                console.log(`Installed skills: ${skills.length}`);
                skills.forEach((skill) => {
                    console.log(
                        `  - ${skill.name}${skill.version ? ` (v${skill.version})` : ''}${skill.managed ? '' : ' [unmanaged]'}`
                    );
                });
                if (staleRecords.length > 0) {
                    console.log(
                        `Stale records (directories deleted manually): ${staleRecords.join(', ')}`
                    );
                }
                console.log(
                    `State lock: ${stateLocked ? `held${lockPid ? ` (pid ${lockPid})` : ''}${lockStale ? ' (possibly stale; auto-reclaimed after 30 seconds)' : ''}` : 'free'}`
                );
                break;
            }

            case 'index': {
                const entries = await fetchSkillsIndex();

                if (options.categories) {
                    const counts = new Map<string, number>();
                    entries.forEach((entry) => {
                        const category = entry.category || 'uncategorized';
                        counts.set(category, (counts.get(category) || 0) + 1);
                    });
                    const categories = Array.from(counts.entries())
                        .map(([category, count]) => ({ category, count }))
                        .sort((a, b) => b.count - a.count);

                    if (json) {
                        printJson({
                            command: 'index',
                            mode: 'categories',
                            total: entries.length,
                            count: categories.length,
                            category_count: categories.length,
                            categories,
                            index: getSkillsIndexMeta()
                        });
                        break;
                    }

                    console.log(
                        `Skills index: ${entries.length} skills in ${categories.length} categories:\n`
                    );
                    categories.forEach((item) => {
                        console.log(`  ${item.category} (${item.count})`);
                    });
                    console.log('');
                    console.log(
                        'Browse a category: getskill index --category <category> --json'
                    );
                    break;
                }

                const categoryFilter = asStringValue(options.category);
                const filtered = categoryFilter
                    ? entries.filter(
                          (entry) =>
                              (
                                  entry.category || 'uncategorized'
                              ).toLowerCase() === categoryFilter.toLowerCase()
                      )
                    : entries;
                const limit = positiveIntOption(options, 'limit') ?? 100;
                const page = positiveIntOption(options, 'page') ?? 1;
                const start = (page - 1) * limit;
                const pageItems = filtered
                    .slice(start, start + limit)
                    .map((entry) => ({
                        name: entry.id,
                        description: truncateText(entry.description || '', 120),
                        version: entry.version || 'unknown',
                        category: entry.category || 'uncategorized'
                    }));
                const hasMore = start + pageItems.length < filtered.length;

                if (json) {
                    const payload: Record<string, unknown> = {
                        command: 'index',
                        mode: 'list',
                        category: categoryFilter ?? null,
                        total: filtered.length,
                        page,
                        limit,
                        count: pageItems.length,
                        has_more: hasMore,
                        skills: pageItems,
                        index: getSkillsIndexMeta()
                    };
                    if (pageItems.length === 0 && categoryFilter) {
                        payload.message = `No skills in category "${categoryFilter}"`;
                        const similar = [
                            ...new Set(
                                entries.map(
                                    (entry) => entry.category || 'uncategorized'
                                )
                            )
                        ].filter((category) =>
                            category
                                .toLowerCase()
                                .includes(categoryFilter.toLowerCase())
                        );
                        payload.hint = similar.length
                            ? `Similar categories: ${similar.slice(0, 5).join(', ')}; run getskill index --categories to see all category names`
                            : 'Run getskill index --categories to see all category names';
                    } else if (hasMore) {
                        payload.hint = `More results available: use --page ${
                            page + 1
                        } to paginate, or --category <category> to narrow down`;
                    }
                    printJson(payload);
                    break;
                }

                if (pageItems.length === 0) {
                    console.log(
                        categoryFilter
                            ? `No skills in category "${categoryFilter}".`
                            : 'The skills index is empty.'
                    );
                    if (categoryFilter) {
                        console.log(
                            'Hint: run getskill index --categories to see all category names'
                        );
                    }
                    break;
                }

                console.log(
                    `Skills index (${
                        categoryFilter ? `category: ${categoryFilter}, ` : ''
                    }${filtered.length} total, page ${page} showing ${
                        pageItems.length
                    }):\n`
                );
                pageItems.forEach((item, index) => {
                    console.log(
                        `${start + index + 1}. ${item.name} (v${item.version})`
                    );
                    if (item.description) {
                        console.log(`   ${item.description}`);
                    }
                });
                if (hasMore) {
                    console.log('');
                    console.log(
                        `More results: getskill index --page ${page + 1}${
                            categoryFilter
                                ? ` --category ${categoryFilter}`
                                : ''
                        }`
                    );
                }
                break;
            }

            case 'agents':
                if (json) {
                    printAgentsJson();
                } else {
                    printAgents();
                }
                break;

            case 'show': {
                const skillName = restArgs[0];
                if (!skillName) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        'Provide a skill name. Usage: getskill show <skill> [--json]'
                    );
                }
                if (restArgs.length > 1) {
                    throw new GetSkillError(
                        'INVALID_ARGS',
                        `show accepts a single skill name (extra arguments: ${restArgs.slice(1).join(' ')})`
                    );
                }
                errorSkill = skillName;

                const entry = await findSkillIndexEntry(skillName);
                if (!entry) {
                    throw new GetSkillError(
                        'SKILL_NOT_FOUND',
                        `Skill not found: ${skillName}. Run getskill search <keyword> to list available skills`
                    );
                }

                let markdown = await fetchSkillMarkdown(skillName, entry);
                let source: 'remote' | 'local' | null = markdown
                    ? 'remote'
                    : null;
                if (!markdown) {
                    // 站点未提供预览时回退到本地已安装/已缓存的 SKILL.md
                    const info = getInstalledSkillInfo(skillName);
                    for (const dir of [info.skillDir, info.repoPath]) {
                        const file = path.join(dir, 'SKILL.md');
                        if (fs.existsSync(file)) {
                            markdown = fs.readFileSync(file, 'utf8');
                            source = 'local';
                            break;
                        }
                    }
                }

                if (json) {
                    const payload: Record<string, unknown> = {
                        command: 'show',
                        skill: entry.id,
                        version: entry.version || 'unknown',
                        description: entry.description || '',
                        source,
                        skill_md: markdown,
                        index: getSkillsIndexMeta()
                    };
                    if (!markdown) {
                        payload.hint =
                            'The site does not provide a SKILL.md preview and no local copy exists; run getskill install <skill> and read SKILL.md in the skill directory';
                    }
                    printJson(payload);
                    break;
                }

                console.log(
                    `Skill: ${entry.id} (v${entry.version || 'unknown'})`
                );
                if (entry.description) {
                    console.log(`Description: ${entry.description}`);
                }
                console.log('');
                if (markdown) {
                    console.log(markdown);
                } else {
                    console.log(
                        'The site does not provide a SKILL.md preview and no local copy exists; run getskill install <skill> and read SKILL.md in the skill directory.'
                    );
                }
                break;
            }

            case 'path': {
                if (json) {
                    const config = getConfigSummary();
                    printJson({
                        command: 'path',
                        agent: config.agent,
                        agent_label: config.agentLabel,
                        skills_dir: config.skillsDir,
                        skills_dir_source: config.sources.skillsDir,
                        cache_dir: config.cacheDir,
                        config_file: config.configFile,
                        state_file: config.stateFile,
                        base_url: config.baseUrl,
                        restart_command: config.restartCommand
                    });
                    break;
                }
                printPaths();
                break;
            }

            case 'config':
                handleConfigCommand(restArgs, json);
                break;

            case 'mcp':
                // MCP stdio server 天然输出 JSON-RPC，无需 --json；
                // 进程常驻直到 stdin 结束，stdout 纯净由 runMcpServer 保证
                await runMcpServer(getCliVersion());
                break;

            case 'clean': {
                const cacheDir = getSkillsCacheDirectory();
                const keepIndex = options['keep-index'] === true;
                const removed: string[] = [];
                // --keep-index 保留的索引缓存文件（含旧版 skills-index.json，避免误删离线可用的旧缓存）
                const indexCacheFiles = new Set([
                    'skills.json',
                    'skills-hash.json',
                    'skills-index.json'
                ]);

                // H8：缓存目录等于或包含技能目录时拒绝清理，
                // 防止 cache-dir 误配置导致 clean 删掉已安装技能
                const skillsDir = getSkillsDirectory();
                const assertCacheCleanable = (dir: string): void => {
                    if (isPathWithin(dir, skillsDir)) {
                        throw new GetSkillError(
                            'INVALID_ARGS',
                            `Cache directory ${dir} equals or contains the skills directory ${skillsDir}; cleanup refused to protect installed skills. Set a separate directory with getskill config set cache-dir <dir> and retry`
                        );
                    }
                };
                assertCacheCleanable(cacheDir);
                getLegacyCacheDirectories().forEach((legacyDir) => {
                    if (fs.existsSync(legacyDir)) {
                        assertCacheCleanable(legacyDir);
                    }
                });

                if (options['dry-run'] === true) {
                    const wouldRemove: string[] = [];
                    if (fs.existsSync(cacheDir)) {
                        if (keepIndex) {
                            fs.readdirSync(cacheDir).forEach((entryName) => {
                                if (!indexCacheFiles.has(entryName)) {
                                    wouldRemove.push(
                                        path.join(cacheDir, entryName)
                                    );
                                }
                            });
                        } else {
                            wouldRemove.push(cacheDir);
                        }
                    }
                    getLegacyCacheDirectories().forEach((legacyDir) => {
                        if (fs.existsSync(legacyDir)) {
                            wouldRemove.push(legacyDir);
                        }
                    });
                    if (json) {
                        printJson({
                            command: 'clean',
                            dry_run: true,
                            would_remove: wouldRemove,
                            kept_index: keepIndex,
                            cache_dir: cacheDir
                        });
                    } else {
                        console.log(
                            '[dry-run] clean preview (nothing was deleted):'
                        );
                        if (wouldRemove.length === 0) {
                            console.log('  (no cache to clean)');
                        } else {
                            wouldRemove.forEach((dir) =>
                                console.log(`  - ${dir}`)
                            );
                        }
                    }
                    break;
                }

                if (fs.existsSync(cacheDir)) {
                    if (keepIndex) {
                        // 保留索引缓存，只清理技能包缓存
                        fs.readdirSync(cacheDir).forEach((entryName) => {
                            if (indexCacheFiles.has(entryName)) {
                                return;
                            }
                            fs.rmSync(path.join(cacheDir, entryName), {
                                recursive: true,
                                force: true
                            });
                        });
                        removed.push(
                            `${cacheDir} (kept skills.json / skills-hash.json)`
                        );
                    } else {
                        fs.rmSync(cacheDir, { recursive: true, force: true });
                        removed.push(cacheDir);
                    }
                }

                getLegacyCacheDirectories().forEach((legacyDir) => {
                    if (fs.existsSync(legacyDir)) {
                        fs.rmSync(legacyDir, { recursive: true, force: true });
                        removed.push(legacyDir);
                    }
                });

                if (json) {
                    printJson({
                        command: 'clean',
                        removed,
                        kept_index: keepIndex,
                        cache_dir: cacheDir
                    });
                    break;
                }

                if (removed.length === 0) {
                    console.log('Cache directory does not exist');
                } else {
                    removed.forEach((dir) => console.log(`Cleaned: ${dir}`));
                    if (keepIndex) {
                        console.log(
                            'Kept index cache skills.json / skills-hash.json'
                        );
                    } else {
                        console.log(
                            'Hint: the index cache was cleaned too; the next search/index will re-download it. Add --keep-index to keep it'
                        );
                    }
                }
                break;
            }

            default: {
                const suggestion = suggestCommand(command);
                throw new GetSkillError(
                    'INVALID_ARGS',
                    `Unknown command: ${command}${suggestion ? ` (did you mean getskill ${suggestion}?)` : ''}. Run getskill --help to see all commands`
                );
            }
        }
    } catch (error) {
        const message = errorMessage(error);
        logger.error('Error while running the command:', message);
        // 解析阶段抛错时 options 尚未赋值，需回退扫描原始参数识别 --json
        const jsonRequested =
            options.json === true ||
            args.some(
                (arg) =>
                    arg === '--json' || /^--json=(true|1|yes|on)$/i.test(arg)
            );
        if (jsonRequested) {
            const payload: Record<string, unknown> = {
                command: command ?? null,
                error: errorPayload(error, errorSkill ?? undefined)
            };
            if (errorSkill) {
                payload.skill = errorSkill;
            }
            if (searchKeyword) {
                payload.keyword = searchKeyword;
            }
            printJson(payload);
        }
        process.exit(1);
    }
}

export {
    getCliVersion,
    searchSkills,
    downloadSkill,
    updateSkill,
    updateAllSkills,
    uninstallSkill,
    listLocalSkills,
    getInstalledSkillInfo,
    pruneInstallState,
    restartAgentGateway,
    getSkillsDirectory,
    getSkillsCacheDirectory,
    getConfigSummary,
    getConfigFilePath,
    getStateFilePath,
    listAgents,
    getAgentName,
    getAgentLabel,
    setConfigValue,
    unsetConfigValue,
    setBaseUrl,
    setAgent,
    setSkillsDir,
    setCacheDir,
    getBaseUrl,
    cloneOrUpdateRepo,
    copySkillFiles,
    fetchSkillMarkdown,
    fetchSkillsIndex
};

if (require.main === module) {
    void cli();
}
