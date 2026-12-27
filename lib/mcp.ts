import fs from 'fs';
import path from 'path';
import readline from 'readline';

import { getAgentName, getAgentRestartCommand } from './config';
import {
    activationFields,
    buildStatusPayload,
    errorPayload,
    maintenanceHint
} from './envelope';
import { GetSkillError } from './errors';
import {
    fetchSkillMarkdown,
    findSkillIndexEntry,
    getSkillsIndexMeta,
    searchSkillsPage
} from './network';
import {
    downloadSkill,
    restartAgentGateway,
    updateAllSkills,
    updateSkill
} from './skill-manager';
import { getInstalledSkillInfo } from './state';

/**
 * 零依赖 MCP（Model Context Protocol）stdio server：
 * JSON-RPC 2.0，按行分隔 JSON；stdin 读请求、stdout 写响应。
 * 不引入 @modelcontextprotocol/sdk，手写协议；工具实现复用
 * CLI 的 search/show/install/update/status 同一套逻辑与门禁。
 */

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

interface McpToolDefinition {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDefinition[] = [
    {
        name: 'getskill_search',
        description:
            'Search the getskill.bot skill registry (12,800+ free SKILL.md skill packs). Returns candidate skills with id/name/description/version/category and local install status (installed/installed_version/suggested_action), plus pagination metadata (total/page/limit/has_more). Search only returns candidates and descriptions; it never auto-installs — the agent decides which skill is needed from the descriptions and calls getskill_install itself.',
        inputSchema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description:
                        'Search keyword(s); multiple words use AND matching (quote multi-word queries)'
                },
                limit: {
                    type: 'integer',
                    description: 'Results per page (default 10, max 50)',
                    default: 10,
                    minimum: 1,
                    maximum: 50
                },
                page: {
                    type: 'integer',
                    description: 'Page number, 1-based (default 1)',
                    default: 1,
                    minimum: 1
                }
            },
            required: ['query']
        }
    },
    {
        name: 'getskill_show',
        description:
            'Preview the full SKILL.md of a skill before installing (remote first, local fallback). Returns the complete markdown so the agent can judge whether the skill fits the task.',
        inputSchema: {
            type: 'object',
            properties: {
                skill: {
                    type: 'string',
                    description: 'Skill id or name from the registry'
                }
            },
            required: ['skill']
        }
    },
    {
        name: 'getskill_install',
        description:
            'Install a skill from the getskill.bot registry into the configured skills directory. Fail-closed: the target must be explicitly configured (agent/skills-dir via config file, CLI flags or GETSKILL_* env vars), otherwise it fails with TARGET_NOT_CONFIGURED. After a successful install the agent MUST read the full SKILL.md at skill_md_path and follow its instructions. The success envelope includes skill_md_path/next_step/maintenance and, when the search-skills-first habit skill is not installed yet, a habit_skill suggestion.',
        inputSchema: {
            type: 'object',
            properties: {
                skill: {
                    type: 'string',
                    description: 'Skill id or name to install'
                },
                force: {
                    type: 'boolean',
                    description:
                        'Force reinstall even when the same version is installed; also confirms overwriting an unmanaged manual directory (UNMANAGED_SKILL protection)'
                }
            },
            required: ['skill']
        }
    },
    {
        name: 'getskill_update',
        description:
            'Update installed skills to the latest site versions: pass skill to update one skill, or all=true to update every installed skill. Never downgrades silently; same fail-closed target gate as getskill_install (TARGET_NOT_CONFIGURED).',
        inputSchema: {
            type: 'object',
            properties: {
                skill: {
                    type: 'string',
                    description:
                        'Skill id or name to update (omit when all=true)'
                },
                all: {
                    type: 'boolean',
                    description:
                        'Update all installed skills in one batch (does not accept a skill argument)'
                }
            }
        }
    },
    {
        name: 'getskill_status',
        description:
            'One-shot read-only status: target skills directory and install gate (explicit_target), index cache freshness, installed skills, stale records, state lock and CLI version.',
        inputSchema: {
            type: 'object',
            properties: {}
        }
    }
];

/** 工具业务失败但需要携带完整信封（如 update --all 的部分失败）。 */
class McpToolError extends Error {
    readonly payload: Record<string, unknown>;

    constructor(payload: Record<string, unknown>) {
        super('MCP tool business failure');
        this.name = 'McpToolError';
        this.payload = payload;
    }
}

function requireStringArg(args: Record<string, unknown>, name: string): string {
    const value = args[name];
    if (typeof value !== 'string' || value.trim() === '') {
        throw new GetSkillError(
            'INVALID_ARGS',
            `Missing or invalid argument "${name}" (expected a non-empty string)`
        );
    }
    return value.trim();
}

function optionalIntArg(
    args: Record<string, unknown>,
    name: string,
    fallback: number
): number {
    const value = args[name];
    if (value === undefined || value === null) {
        return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        throw new GetSkillError(
            'INVALID_ARGS',
            `Argument "${name}" must be a positive integer (got: ${JSON.stringify(value)})`
        );
    }
    return value;
}

function optionalBoolArg(args: Record<string, unknown>, name: string): boolean {
    const value = args[name];
    if (value === undefined || value === null) {
        return false;
    }
    if (typeof value !== 'boolean') {
        throw new GetSkillError(
            'INVALID_ARGS',
            `Argument "${name}" must be a boolean (got: ${JSON.stringify(value)})`
        );
    }
    return value;
}

/** 与 CLI search --json 信封同构。 */
async function callSearch(
    args: Record<string, unknown>
): Promise<Record<string, unknown>> {
    const query = requireStringArg(args, 'query');
    const limit = Math.min(optionalIntArg(args, 'limit', 10), 50);
    const page = optionalIntArg(args, 'page', 1);
    const pageResult = await searchSkillsPage(query, { limit, page });
    const payload: Record<string, unknown> = {
        command: 'search',
        keyword: query,
        total: pageResult.total,
        page: pageResult.page,
        limit: pageResult.limit,
        count: pageResult.results.length,
        has_more: pageResult.has_more,
        results: pageResult.results,
        index: getSkillsIndexMeta()
    };
    if (pageResult.results.length === 0) {
        payload.message = `No skills matched "${query}"`;
        payload.hint =
            'Retry with different keywords (multiple words use AND matching, try fewer words); browse categories with the CLI: getskill index --categories';
    }
    return payload;
}

/** 与 CLI show --json 同流程：远程优先，本地已安装/缓存回退。 */
async function callShow(
    args: Record<string, unknown>
): Promise<Record<string, unknown>> {
    const skillName = requireStringArg(args, 'skill');
    const entry = await findSkillIndexEntry(skillName);
    if (!entry) {
        throw new GetSkillError(
            'SKILL_NOT_FOUND',
            `Skill not found: ${skillName}. Call getskill_search to list available skills`
        );
    }

    let markdown = await fetchSkillMarkdown(skillName, entry);
    let source: 'remote' | 'local' | null = markdown ? 'remote' : null;
    if (!markdown) {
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
            'The site does not provide a SKILL.md preview and no local copy exists; call getskill_install and read SKILL.md in the skill directory';
    }
    return payload;
}

/** 与 CLI install --json 同一套逻辑：downloadSkill + activationFields + 可选 reload。 */
async function callInstall(
    args: Record<string, unknown>
): Promise<Record<string, unknown>> {
    const skillName = requireStringArg(args, 'skill');
    const force = optionalBoolArg(args, 'force');
    // downloadSkill 内部执行 assertExplicitSkillsDir：未显式配置目标时报
    // TARGET_NOT_CONFIGURED（fail-closed 门禁与 CLI 完全一致）
    const result = await downloadSkill(skillName, { force });
    const reload = result.upToDate ? null : await restartAgentGateway();
    return {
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
    };
}

/** 与 CLI update / update --all --json 同一套逻辑。 */
async function callUpdate(
    args: Record<string, unknown>
): Promise<Record<string, unknown>> {
    const all = optionalBoolArg(args, 'all');
    if (all) {
        const skill = args.skill;
        if (skill !== undefined && skill !== null && skill !== '') {
            throw new GetSkillError(
                'INVALID_ARGS',
                'getskill_update with all=true does not accept a skill argument; to update a specific skill pass only skill'
            );
        }
        const { results, pruned } = await updateAllSkills({});
        const succeeded = results.filter((item) => item.ok).length;
        const skipped = results.filter((item) => item.skipped);
        const failed = results.filter((item) => !item.ok && !item.skipped);
        const anyUpdated = results.some(
            (item) => item.ok && item.status === 'updated'
        );
        const reload = anyUpdated ? await restartAgentGateway() : null;
        const payload: Record<string, unknown> = {
            command: 'update',
            all: true,
            total: results.length,
            succeeded,
            skipped: skipped.length,
            failed: failed.length,
            pruned,
            index: getSkillsIndexMeta(),
            reload_command: reload?.command ?? getAgentRestartCommand(),
            reloaded: reload ? (reload.attempted ? reload.ok : null) : null,
            maintenance: maintenanceHint(),
            results
        };
        if (failed.length > 0) {
            throw new McpToolError(payload);
        }
        return payload;
    }

    const skillName = requireStringArg(args, 'skill');
    const result = await updateSkill(skillName, {});
    const reload = result.upToDate ? null : await restartAgentGateway();
    return {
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
    };
}

const TOOL_COMMANDS: Record<string, string> = {
    getskill_search: 'search',
    getskill_show: 'show',
    getskill_install: 'install',
    getskill_update: 'update',
    getskill_status: 'status'
};

/** tools/call：成功返回文本 JSON 信封；业务失败返回 isError + 错误信封。 */
async function callTool(
    params: Record<string, unknown>
): Promise<Record<string, unknown>> {
    const name = typeof params.name === 'string' ? params.name : '';
    const rawArgs = params.arguments;
    const args =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
    const skillArg = typeof args.skill === 'string' ? args.skill : undefined;

    try {
        let payload: Record<string, unknown>;
        switch (name) {
            case 'getskill_search':
                payload = await callSearch(args);
                break;
            case 'getskill_show':
                payload = await callShow(args);
                break;
            case 'getskill_install':
                payload = await callInstall(args);
                break;
            case 'getskill_update':
                payload = await callUpdate(args);
                break;
            case 'getskill_status':
                payload = buildStatusPayload();
                break;
            default:
                throw new GetSkillError(
                    'INVALID_ARGS',
                    `Unknown tool: ${name || '(missing name)'}. Call tools/list to see the available tools`
                );
        }
        return {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }]
        };
    } catch (error) {
        const payload: Record<string, unknown> =
            error instanceof McpToolError
                ? error.payload
                : {
                      command: TOOL_COMMANDS[name] ?? 'mcp',
                      ...(skillArg ? { skill: skillArg } : {}),
                      ...(name === 'getskill_search' &&
                      typeof args.query === 'string'
                          ? { keyword: args.query }
                          : {}),
                      error: errorPayload(error, skillArg)
                  };
        return {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
            isError: true
        };
    }
}

interface JsonRpcMessage {
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
}

/** 响应直接写 stdout（绕过已被重定向到 stderr 的 console.log）。 */
function writeMessage(message: Record<string, unknown>): void {
    process.stdout.write(`${JSON.stringify(message)}\n`);
}

function rpcResult(
    id: string | number | null,
    result: Record<string, unknown>
): void {
    writeMessage({ jsonrpc: '2.0', id, result });
}

function rpcError(
    id: string | number | null,
    code: number,
    message: string
): void {
    writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleLine(line: string, version: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) {
        return;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        rpcError(null, -32700, 'Parse error: invalid JSON');
        return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        rpcError(
            null,
            -32600,
            'Invalid Request: expected a JSON-RPC 2.0 object'
        );
        return;
    }

    const message = parsed as JsonRpcMessage;
    const hasId = message.id !== undefined && message.id !== null;
    const method = typeof message.method === 'string' ? message.method : '';
    if (!method) {
        if (hasId) {
            rpcError(
                message.id ?? null,
                -32600,
                'Invalid Request: missing method'
            );
        }
        return;
    }
    // 通知（无 id）一律不回包，未知通知直接忽略
    if (!hasId) {
        return;
    }

    const params =
        message.params && typeof message.params === 'object'
            ? message.params
            : {};

    switch (method) {
        case 'initialize': {
            const requested =
                typeof params.protocolVersion === 'string'
                    ? params.protocolVersion
                    : '';
            const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
                requested
            )
                ? requested
                : DEFAULT_PROTOCOL_VERSION;
            rpcResult(message.id ?? null, {
                protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: 'getskill', version }
            });
            return;
        }
        case 'ping':
            rpcResult(message.id ?? null, {});
            return;
        case 'tools/list':
            rpcResult(message.id ?? null, { tools: MCP_TOOLS });
            return;
        case 'tools/call':
            rpcResult(message.id ?? null, await callTool(params));
            return;
        default:
            rpcError(message.id ?? null, -32601, `Method not found: ${method}`);
    }
}

/**
 * 启动 MCP stdio server（常驻整个进程生命周期）：
 * - console.log（含 logger.info）全部重定向 stderr，stdout 只输出协议响应；
 * - 请求按到达顺序串行处理，保证响应顺序；
 * - stdin 结束（close）后处理完在途请求即干净退出。
 */
export function runMcpServer(version: string): Promise<void> {
    console.log = (...args: unknown[]) => {
        console.error(...args);
    };

    return new Promise<void>((resolve) => {
        const rl = readline.createInterface({
            input: process.stdin,
            crlfDelay: Infinity
        });
        let queue: Promise<void> = Promise.resolve();

        rl.on('line', (line: string) => {
            queue = queue
                .then(() => handleLine(line, version))
                .catch((error: unknown) => {
                    console.error(
                        'MCP request handling failed:',
                        error instanceof Error ? error.message : String(error)
                    );
                });
        });

        rl.on('close', () => {
            void queue.then(() => {
                resolve();
                // 立即退出，避免 HTTP keep-alive 等残留句柄拖延进程结束
                setImmediate(() => process.exit(0));
            });
        });
    });
}
