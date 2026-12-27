import fs from 'fs';
import path from 'path';

import {
    getAgentRestartCommand,
    getConfigSummary,
    getStateFilePath
} from './config';
import type { ResolvedConfig } from './config';
import { GetSkillError, getErrorCode } from './errors';
import {
    normalizeSkillIndexKey,
    peekSkillsIndexCache,
    readCachedIndexEntries
} from './network';
import {
    STATE_LOCK_STALE_MS,
    listInstalledSkillNames,
    listLocalSkillsDetailed,
    readInstallState,
    recordMatchesCurrentSkillsDir
} from './state';
import type { RestartAgentResult } from './skill-manager';
import type { DownloadResult, LocalSkillDetail } from './types';

/**
 * CLI 与 MCP server 共享的结果信封构件：
 * 错误载荷、安装/更新激活信号、习惯技能引导、版本与 status 汇总。
 * 从 main.ts 抽出以便 lib/mcp.ts 复用同一套逻辑（不引入循环依赖）。
 */

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function editDistance(a: string, b: string): number {
    const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
        let previous = dp[0];
        dp[0] = i;
        for (let j = 1; j <= b.length; j += 1) {
            const temp = dp[j];
            dp[j] = Math.min(
                dp[j] + 1,
                dp[j - 1] + 1,
                previous + (a[i - 1] === b[j - 1] ? 0 : 1)
            );
            previous = temp;
        }
    }
    return dp[b.length];
}

/** SKILL_NOT_FOUND 的离线 did-you-mean：本地索引缓存中编辑距离 ≤2 的前 3 个。 */
export function suggestSkillNames(skillName: string): string[] {
    const entries = readCachedIndexEntries();
    if (!entries || entries.length === 0) {
        return [];
    }
    const key = normalizeSkillIndexKey(skillName);
    if (!key) {
        return [];
    }
    return entries
        .map((entry) => ({
            id: entry.id,
            score: editDistance(key, normalizeSkillIndexKey(entry.id))
        }))
        .filter((item) => item.score <= 2)
        .sort((a, b) => a.score - b.score || a.id.localeCompare(b.id))
        .slice(0, 3)
        .map((item) => item.id);
}

/** 统一错误载荷：SKILL_NOT_FOUND 附带相近技能名建议（suggestions）。 */
export function errorPayload(
    error: unknown,
    skillName?: string
): Record<string, unknown> {
    const code = getErrorCode(error);
    const payload: Record<string, unknown> = {
        code,
        message: errorMessage(error)
    };
    const suggestions =
        error instanceof GetSkillError && error.suggestions?.length
            ? error.suggestions
            : code === 'SKILL_NOT_FOUND' && skillName
              ? suggestSkillNames(skillName)
              : [];
    if (suggestions.length > 0) {
        payload.suggestions = suggestions;
        payload.message = `${payload.message} (did you mean: ${suggestions.join(', ')}?)`;
    }
    return payload;
}

/**
 * 任务完成后的收尾维护提示：Agent 用技能完成用户任务后，
 * 应按此提示更新/卸载技能、清理缓存并升级 getskill CLI 本体。
 */
export function maintenanceHint(): Record<string, unknown> {
    return {
        when: 'after_task',
        message:
            'After finishing the user task, run post-task maintenance: update installed skills, uninstall temporary skills no longer needed, clean the skill package cache, and upgrade the getskill CLI itself',
        steps: [
            {
                command: 'getskill update --all --json',
                purpose: 'Update installed skills to the latest site versions'
            },
            {
                command: 'getskill uninstall <skill> --json',
                purpose:
                    'Uninstall skills installed temporarily for this task and no longer needed (keep long-term ones)'
            },
            {
                command: 'getskill clean --keep-index --json',
                purpose:
                    'Clean skill package download/extraction cache (keep the index cache)'
            },
            {
                command: 'npm i -g @workskills/getskill@latest',
                purpose:
                    'Upgrade the getskill CLI itself; verify with getskill --version afterwards'
            }
        ]
    };
}

/** 习惯技能 id：装一次即可让 Agent 养成「任务前先搜技能」的习惯。 */
export const HABIT_SKILL_ID = 'search-skills-first';

/**
 * 习惯技能引导（纯增量字段）：本次安装/更新的技能不是 search-skills-first
 * 且本机尚未安装它时，建议顺手装一次，让「先搜技能」成为永久习惯。
 * 已安装或本次就是装它时返回 null（不加字段）。
 */
export function habitSkillField(
    result: DownloadResult
): Record<string, unknown> | null {
    const habitKey = normalizeSkillIndexKey(HABIT_SKILL_ID);
    if (normalizeSkillIndexKey(result.skillName) === habitKey) {
        return null;
    }
    const alreadyInstalled = listInstalledSkillNames().some(
        (name) => normalizeSkillIndexKey(name) === habitKey
    );
    if (alreadyInstalled) {
        return null;
    }
    return {
        id: HABIT_SKILL_ID,
        command: `getskill install ${HABIT_SKILL_ID} --json`,
        why: 'Tiny habit skill: reminds the agent to search GetSkill for existing skills before every task. Install it once to make skill-search a permanent habit.'
    };
}

/** install/update 成功后的「下一步」信号：SKILL.md 路径 + 生效方式 + 收尾维护提示。 */
export function activationFields(
    result: DownloadResult,
    reload: RestartAgentResult | null
): Record<string, unknown> {
    const installDir = result.files[0] ?? null;
    const skillMdPath = installDir ? path.join(installDir, 'SKILL.md') : null;
    const habit = habitSkillField(result);
    return {
        skill_md_path: skillMdPath,
        next_step: result.upToDate
            ? `The skill is already up to date; no action needed. When using it, read ${skillMdPath ?? 'SKILL.md'} and follow its instructions`
            : `Read ${skillMdPath ?? 'SKILL.md'} and follow its instructions to use the skill; if the host agent does not auto-load new skills, restart the session or run the reload command`,
        reload_command: reload?.command ?? getAgentRestartCommand(),
        reloaded: reload ? (reload.attempted ? reload.ok : null) : null,
        maintenance: maintenanceHint(),
        ...(habit ? { habit_skill: habit } : {})
    };
}

export function getCliVersion(): string {
    // dist/lib/envelope.js 布局需要向上两级才能找到包根 package.json
    const candidatePaths = [
        path.join(__dirname, 'package.json'),
        path.resolve(__dirname, '..', 'package.json'),
        path.resolve(__dirname, '..', '..', 'package.json')
    ];

    try {
        for (const packageJsonPath of candidatePaths) {
            if (!fs.existsSync(packageJsonPath)) {
                continue;
            }

            const packageJson = JSON.parse(
                fs.readFileSync(packageJsonPath, 'utf8')
            ) as {
                version?: string;
            };
            return packageJson.version || 'unknown';
        }

        return 'unknown';
    } catch {
        return 'unknown';
    }
}

/** status 命令的原始汇总（JSON 信封与文本输出共用）。 */
export interface StatusSummary {
    config: ResolvedConfig;
    index: {
        exists: boolean;
        fetched_at: string | null;
        skill_count: number;
        stale: boolean;
        hash: string | null;
    };
    skills: LocalSkillDetail[];
    staleRecords: string[];
    stateLocked: boolean;
    lockPid: number | null;
    lockStale: boolean;
}

export function collectStatus(): StatusSummary {
    const config = getConfigSummary();
    const cacheInfo = peekSkillsIndexCache();
    const skills = listLocalSkillsDetailed();
    const state = readInstallState();
    const staleRecords = Object.values(state.skills)
        .filter(recordMatchesCurrentSkillsDir)
        .filter(
            (record) => record.installDir && !fs.existsSync(record.installDir)
        )
        .map((record) => record.inputSkillName || record.localSkillName);
    const lockPath = `${getStateFilePath()}.lock`;
    const stateLocked = fs.existsSync(lockPath);
    let lockPid: number | null = null;
    let lockStale = false;
    if (stateLocked) {
        try {
            const lockStat = fs.statSync(lockPath);
            lockStale = Date.now() - lockStat.mtimeMs > STATE_LOCK_STALE_MS;
            const pid = Number(fs.readFileSync(lockPath, 'utf8').trim());
            lockPid = Number.isInteger(pid) && pid > 0 ? pid : null;
        } catch {
            // 锁文件不可读时仅报告占用状态
        }
    }
    const index = cacheInfo
        ? { exists: true, ...cacheInfo }
        : {
              exists: false,
              fetched_at: null,
              skill_count: 0,
              stale: true,
              hash: null
          };

    return {
        config,
        index,
        skills,
        staleRecords,
        stateLocked,
        lockPid,
        lockStale
    };
}

/** status --json 信封（MCP getskill_status 工具复用同一汇总）。 */
export function buildStatusPayload(
    summary: StatusSummary = collectStatus()
): Record<string, unknown> {
    const { config, index, skills, staleRecords } = summary;
    return {
        command: 'status',
        cli_version: getCliVersion(),
        agent: config.agent,
        agent_label: config.agentLabel,
        skills_dir: config.skillsDir,
        skills_dir_source: config.sources.skillsDir,
        explicit_target: config.sources.skillsDir !== 'detect',
        cache_dir: config.cacheDir,
        base_url: config.baseUrl,
        config_file: config.configFile,
        state_file: config.stateFile,
        restart_command: config.restartCommand,
        index,
        installed: { count: skills.length, skills },
        stale_records: staleRecords,
        state_locked: summary.stateLocked,
        lock_pid: summary.lockPid,
        lock_stale: summary.lockStale
    };
}
