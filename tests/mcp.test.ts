import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import type { AddressInfo } from 'net';

import type { SkillIndexEntry } from '../lib/types';

/**
 * MCP stdio server 契约测试：参照 agent-contract.test.ts 的 spawn 模式，
 * 用本地 HTTP fixture 提供索引/ZIP/SKILL.md，子进程跑 `main.ts mcp`，
 * 通过 stdin/stdout 的行分隔 JSON-RPC 交互。
 */

const projectRoot = path.resolve(__dirname, '..');

function makeEntry(overrides: Partial<SkillIndexEntry> = {}): SkillIndexEntry {
    return {
        id: 'pdf-extract',
        name: 'pdf-extract',
        description: 'Extract text from PDF files',
        version: '1.0.0',
        file: 'skills/pdf-extract.zip',
        ...overrides
    };
}

function habitEntry(): SkillIndexEntry {
    return makeEntry({
        id: 'search-skills-first',
        name: 'search-skills-first',
        description: 'Search GetSkill for existing skills before every task',
        file: 'skills/search-skills-first.zip'
    });
}

function crc32(data: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/** 构造最小 stored（method 0）zip，含真实 CRC（extractZip 会校验）。 */
function makeStoredZip(files: Record<string, string>): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;

    Object.entries(files).forEach(([name, content]) => {
        const nameBuf = Buffer.from(name, 'utf8');
        const data = Buffer.from(content, 'utf8');
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 8); // method 0 = stored
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        locals.push(local, nameBuf, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, nameBuf);

        offset += 30 + nameBuf.length + data.length;
    });

    const centralBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(Object.keys(files).length, 8);
    eocd.writeUInt16LE(Object.keys(files).length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);

    return Buffer.concat([...locals, centralBuf, eocd]);
}

interface RpcMessage {
    jsonrpc: string;
    id: number | string | null;
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
}

interface ToolDefinition {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

const sessions: McpSession[] = [];

/** 行分隔 JSON-RPC 会话：stdout 每一行都必须是合法 JSON（纯净性即契约）。 */
class McpSession {
    private child: ChildProcess;
    private buffer = '';
    private nextId = 1;
    private pending = new Map<
        number,
        {
            resolve: (message: RpcMessage) => void;
            reject: (error: Error) => void;
            timer: NodeJS.Timeout;
        }
    >();
    /** 无法匹配到请求 id 的响应（如 -32700 的 id=null）。 */
    readonly unmatched: RpcMessage[] = [];
    readonly stderr: string[] = [];
    private exited: Promise<number>;

    constructor(
        home: string,
        baseUrl: string,
        envPatch: Record<string, string | undefined> = {}
    ) {
        this.child = spawn(
            process.execPath,
            [require.resolve('tsx/cli'), 'main.ts', 'mcp'],
            {
                cwd: projectRoot,
                env: {
                    ...process.env,
                    GETSKILL_HOME: home,
                    GETSKILL_CACHE_DIR: path.join(home, 'cache'),
                    GETSKILL_SKILLS_DIR: path.join(home, 'skills'),
                    GETSKILL_BASE_URL: baseUrl,
                    // 故意开启 info 日志：验证 mcp 模式把过程日志重定向 stderr
                    GETSKILL_LOG_LEVEL: 'info',
                    ...envPatch
                },
                stdio: ['pipe', 'pipe', 'pipe']
            }
        );
        this.child.stdout?.on('data', (chunk) => this.onData(String(chunk)));
        this.child.stderr?.on('data', (chunk) => {
            this.stderr.push(String(chunk));
        });
        this.child.on('error', (error) => this.failAll(error));
        this.exited = new Promise((resolve) => {
            this.child.on('close', (code) => resolve(code ?? -1));
        });
        sessions.push(this);
    }

    private failAll(error: Error): void {
        this.pending.forEach((entry) => {
            clearTimeout(entry.timer);
            entry.reject(error);
        });
        this.pending.clear();
    }

    private onData(text: string): void {
        this.buffer += text;
        let index: number;
        while ((index = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.slice(0, index).trim();
            this.buffer = this.buffer.slice(index + 1);
            if (!line) {
                continue;
            }
            let message: RpcMessage;
            try {
                message = JSON.parse(line) as RpcMessage;
            } catch {
                this.failAll(
                    new Error(`MCP stdout is not pure JSON-RPC: ${line}`)
                );
                return;
            }
            const entry =
                typeof message.id === 'number'
                    ? this.pending.get(message.id)
                    : undefined;
            if (entry) {
                clearTimeout(entry.timer);
                this.pending.delete(message.id as number);
                entry.resolve(message);
            } else {
                this.unmatched.push(message);
            }
        }
    }

    request(
        method: string,
        params?: Record<string, unknown>
    ): Promise<RpcMessage> {
        const id = this.nextId;
        this.nextId += 1;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`MCP request timed out: ${method}`));
            }, 25_000);
            this.pending.set(id, { resolve, reject, timer });
            this.child.stdin?.write(
                `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
            );
        });
    }

    notify(method: string, params?: Record<string, unknown>): void {
        this.child.stdin?.write(
            `${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`
        );
    }

    writeRaw(line: string): void {
        this.child.stdin?.write(`${line}\n`);
    }

    /** 结束 stdin，等待进程干净退出并返回退出码。 */
    async close(): Promise<number> {
        this.child.stdin?.end();
        return this.exited;
    }

    kill(): void {
        this.child.kill();
    }
}

function makeHome(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'getskill-mcp-'));
}

/** 解析 tools/call 的文本 JSON 信封。 */
function toolPayload(message: RpcMessage): Record<string, unknown> {
    expect(message.error).toBeUndefined();
    const content = message.result?.content as Array<{
        type: string;
        text: string;
    }>;
    expect(Array.isArray(content)).toBe(true);
    expect(content[0].type).toBe('text');
    return JSON.parse(content[0].text) as Record<string, unknown>;
}

function errorPayloadOf(message: RpcMessage): Record<string, unknown> {
    expect(message.result?.isError).toBe(true);
    const payload = toolPayload(message);
    return payload.error as Record<string, unknown>;
}

let server: http.Server;
let baseUrl = '';
let entries: SkillIndexEntry[] = [];

describe('mcp stdio server (spawned process)', () => {
    beforeAll(async () => {
        const zip = makeStoredZip({
            'SKILL.md': '# PDF Extract\n\nExtract text from PDF files.'
        });
        server = http.createServer((req, res) => {
            if (req.url === '/manifest.json') {
                res.setHeader('content-type', 'application/json');
                res.end(
                    JSON.stringify({
                        hash: crypto
                            .createHash('sha1')
                            .update(JSON.stringify(entries))
                            .digest('hex')
                            .slice(0, 12),
                        skills: '/data/skills.json'
                    })
                );
                return;
            }
            if (req.url === '/data/skills.json') {
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify({ skills: entries }));
                return;
            }
            if (
                req.url === '/skills/pdf-extract.zip' ||
                req.url === '/skills/search-skills-first.zip'
            ) {
                res.setHeader('content-type', 'application/zip');
                res.end(zip);
                return;
            }
            if (req.url === '/skills/pdf-extract/SKILL.md') {
                res.setHeader('content-type', 'text/markdown');
                res.end('# PDF Extract\n\nExtract text from PDF files.');
                return;
            }
            res.statusCode = 404;
            res.end('not found');
        });
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    beforeEach(() => {
        entries = [makeEntry(), habitEntry()];
    });

    afterEach(() => {
        // 用例失败时兜底回收子进程，避免悬挂
        sessions.splice(0).forEach((session) => session.kill());
    });

    afterAll(async () => {
        await new Promise((resolve) => server.close(resolve));
    });

    it('initialize echoes supported protocolVersion and falls back otherwise', async () => {
        const session = new McpSession(makeHome(), baseUrl);
        const echoed = await session.request('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'vitest', version: '0.0.0' }
        });
        expect(echoed.result?.protocolVersion).toBe('2025-03-26');
        expect(echoed.result?.capabilities).toEqual({ tools: {} });
        expect(echoed.result?.serverInfo).toEqual({
            name: 'getskill',
            version: expect.stringMatching(/^\d+\.\d+\.\d+/)
        });

        const legacy = await session.request('initialize', {
            protocolVersion: '2024-11-05'
        });
        expect(legacy.result?.protocolVersion).toBe('2024-11-05');

        const fallback = await session.request('initialize', {
            protocolVersion: '1999-01-01'
        });
        expect(fallback.result?.protocolVersion).toBe('2025-06-18');

        expect(await session.close()).toBe(0);
    }, 30_000);

    it('ignores notifications, answers ping, and reports -32601/-32700', async () => {
        const session = new McpSession(makeHome(), baseUrl);
        await session.request('initialize', {
            protocolVersion: '2025-06-18'
        });
        session.notify('notifications/initialized');
        session.notify('notifications/something-unknown');

        const ping = await session.request('ping');
        expect(ping.result).toEqual({});

        const unknown = await session.request('resources/list');
        expect(unknown.error?.code).toBe(-32601);

        session.writeRaw('{this is not valid json');
        const pingAgain = await session.request('ping');
        expect(pingAgain.result).toEqual({});
        // 解析错误回 -32700（id=null）；通知没有任何回包
        expect(session.unmatched).toHaveLength(1);
        expect(session.unmatched[0].error?.code).toBe(-32700);

        expect(await session.close()).toBe(0);
    }, 30_000);

    it('tools/list exposes the five tools with valid input schemas', async () => {
        const session = new McpSession(makeHome(), baseUrl);
        const listed = await session.request('tools/list');
        const tools = listed.result?.tools as ToolDefinition[];
        expect(tools.map((tool) => tool.name).sort()).toEqual([
            'getskill_install',
            'getskill_search',
            'getskill_show',
            'getskill_status',
            'getskill_update'
        ]);
        tools.forEach((tool) => {
            expect(tool.description.length).toBeGreaterThan(0);
            expect(tool.inputSchema.type).toBe('object');
            expect(typeof tool.inputSchema.properties).toBe('object');
        });

        const search = tools.find(
            (tool) => tool.name === 'getskill_search'
        ) as ToolDefinition;
        expect(search.inputSchema.required).toEqual(['query']);
        const searchProps = search.inputSchema.properties as Record<
            string,
            Record<string, unknown>
        >;
        expect(searchProps.query.type).toBe('string');
        expect(searchProps.limit.type).toBe('integer');
        expect(searchProps.limit.default).toBe(10);
        expect(searchProps.limit.maximum).toBe(50);
        expect(searchProps.page.default).toBe(1);
        // search 只返回候选，绝不自动安装
        expect(search.description).toContain('never auto-installs');

        const install = tools.find(
            (tool) => tool.name === 'getskill_install'
        ) as ToolDefinition;
        expect(install.inputSchema.required).toEqual(['skill']);
        expect(install.description).toContain('SKILL.md');
        const installProps = install.inputSchema.properties as Record<
            string,
            Record<string, unknown>
        >;
        expect(installProps.force.type).toBe('boolean');

        const show = tools.find(
            (tool) => tool.name === 'getskill_show'
        ) as ToolDefinition;
        expect(show.inputSchema.required).toEqual(['skill']);

        expect(await session.close()).toBe(0);
    }, 30_000);

    it('getskill_search returns candidate results as JSON text', async () => {
        const session = new McpSession(makeHome(), baseUrl);
        const found = await session.request('tools/call', {
            name: 'getskill_search',
            arguments: { query: 'pdf', limit: 5 }
        });
        const payload = toolPayload(found);
        expect(payload.command).toBe('search');
        expect(payload.total).toBe(1);
        expect(payload.limit).toBe(5);
        const results = payload.results as Array<Record<string, unknown>>;
        expect(results[0].full_name).toBe('pdf-extract');
        expect(results[0].installed).toBe(false);
        expect(results[0].suggested_action).toBe('install');

        const missing = await session.request('tools/call', {
            name: 'getskill_search',
            arguments: {}
        });
        expect(errorPayloadOf(missing).code).toBe('INVALID_ARGS');

        expect(await session.close()).toBe(0);
    }, 30_000);

    it('getskill_status reports target, index freshness and CLI version', async () => {
        const home = makeHome();
        const session = new McpSession(home, baseUrl);
        const status = await session.request('tools/call', {
            name: 'getskill_status',
            arguments: {}
        });
        const payload = toolPayload(status);
        expect(payload.command).toBe('status');
        expect(payload.cli_version).toMatch(/^\d+\.\d+\.\d+/);
        expect(payload.skills_dir).toBe(path.join(home, 'skills'));
        expect(payload.explicit_target).toBe(true);
        expect(payload.state_locked).toBe(false);
        expect((payload.index as Record<string, unknown>).exists).toBe(false);
        expect((payload.installed as Record<string, unknown>).count).toBe(0);

        expect(await session.close()).toBe(0);
    }, 30_000);

    it('getskill_show returns the full SKILL.md (remote first)', async () => {
        const session = new McpSession(makeHome(), baseUrl);
        const shown = await session.request('tools/call', {
            name: 'getskill_show',
            arguments: { skill: 'pdf-extract' }
        });
        const payload = toolPayload(shown);
        expect(payload.command).toBe('show');
        expect(payload.skill).toBe('pdf-extract');
        expect(payload.source).toBe('remote');
        expect(payload.skill_md).toContain('# PDF Extract');

        const missing = await session.request('tools/call', {
            name: 'getskill_show',
            arguments: { skill: 'no-such-skill' }
        });
        expect(errorPayloadOf(missing).code).toBe('SKILL_NOT_FOUND');

        expect(await session.close()).toBe(0);
    }, 30_000);

    it('getskill_install keeps the fail-closed TARGET_NOT_CONFIGURED gate', async () => {
        const home = makeHome();
        const session = new McpSession(home, baseUrl, {
            GETSKILL_SKILLS_DIR: undefined,
            GETSKILL_AGENT: undefined
        });
        const refused = await session.request('tools/call', {
            name: 'getskill_install',
            arguments: { skill: 'pdf-extract' }
        });
        expect(errorPayloadOf(refused).code).toBe('TARGET_NOT_CONFIGURED');
        expect(fs.existsSync(path.join(home, 'skills', 'pdf-extract'))).toBe(
            false
        );

        expect(await session.close()).toBe(0);
    }, 30_000);

    it('getskill_install installs with activation fields and habit_skill guidance', async () => {
        const home = makeHome();
        const session = new McpSession(home, baseUrl);
        const installed = await session.request('tools/call', {
            name: 'getskill_install',
            arguments: { skill: 'pdf-extract' }
        });
        const payload = toolPayload(installed);
        expect(payload.status).toBe('installed');
        expect(payload.skill).toBe('pdf-extract');
        expect(typeof payload.skill_md_path).toBe('string');
        expect(fs.existsSync(payload.skill_md_path as string)).toBe(true);
        expect(payload.next_step).toBeTruthy();
        expect((payload.maintenance as Record<string, unknown>).when).toBe(
            'after_task'
        );
        // 习惯技能引导：未安装 search-skills-first 时追加 habit_skill
        const habit = payload.habit_skill as Record<string, unknown>;
        expect(habit.id).toBe('search-skills-first');
        expect(habit.command).toBe(
            'getskill install search-skills-first --json'
        );
        expect(habit.why).toBeTruthy();
        // info 日志开启时过程日志必须走 stderr，stdout 仍是纯 JSON-RPC
        expect(session.stderr.join('')).toContain('Downloading skill');

        // 本次就是装习惯技能：不加 habit_skill
        const habitInstall = await session.request('tools/call', {
            name: 'getskill_install',
            arguments: { skill: 'search-skills-first' }
        });
        const habitPayload = toolPayload(habitInstall);
        expect(habitPayload.status).toBe('installed');
        expect(habitPayload.habit_skill).toBeUndefined();

        // 习惯技能已安装：后续安装不再提示
        const again = await session.request('tools/call', {
            name: 'getskill_install',
            arguments: { skill: 'pdf-extract' }
        });
        const againPayload = toolPayload(again);
        expect(againPayload.status).toBe('skipped');
        expect(againPayload.habit_skill).toBeUndefined();

        expect(await session.close()).toBe(0);
    }, 45_000);

    it('getskill_update supports single skill and all=true batch', async () => {
        const session = new McpSession(makeHome(), baseUrl);
        await session.request('tools/call', {
            name: 'getskill_install',
            arguments: { skill: 'pdf-extract' }
        });

        const single = await session.request('tools/call', {
            name: 'getskill_update',
            arguments: { skill: 'pdf-extract' }
        });
        const singlePayload = toolPayload(single);
        expect(singlePayload.command).toBe('update');
        expect(singlePayload.status).toBe('up_to_date');
        // 本机只装了 pdf-extract，习惯技能未安装 → update 信封同样带 habit_skill 引导
        expect((singlePayload.habit_skill as Record<string, unknown>).id).toBe(
            'search-skills-first'
        );

        const all = await session.request('tools/call', {
            name: 'getskill_update',
            arguments: { all: true }
        });
        const allPayload = toolPayload(all);
        expect(allPayload.all).toBe(true);
        expect(allPayload.total).toBe(1);
        expect(allPayload.failed).toBe(0);
        expect((allPayload.maintenance as Record<string, unknown>).when).toBe(
            'after_task'
        );

        const noArgs = await session.request('tools/call', {
            name: 'getskill_update',
            arguments: {}
        });
        expect(errorPayloadOf(noArgs).code).toBe('INVALID_ARGS');

        const conflicting = await session.request('tools/call', {
            name: 'getskill_update',
            arguments: { all: true, skill: 'pdf-extract' }
        });
        expect(errorPayloadOf(conflicting).code).toBe('INVALID_ARGS');

        expect(await session.close()).toBe(0);
    }, 45_000);

    it('unknown tool names fail with an INVALID_ARGS error envelope', async () => {
        const session = new McpSession(makeHome(), baseUrl);
        const unknown = await session.request('tools/call', {
            name: 'getskill_nope',
            arguments: {}
        });
        expect(errorPayloadOf(unknown).code).toBe('INVALID_ARGS');

        expect(await session.close()).toBe(0);
    }, 30_000);
});
