import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';

import {
    MAX_DOWNLOAD_BYTES,
    MAX_INDEX_RESPONSE_BYTES,
    getBaseUrl,
    getRequestTimeoutMs,
    getSkillsCacheDirectory,
    INDEX_MANIFEST_TIMEOUT_MS,
    SKILLS_INDEX_CACHE_TTL_MS
} from './config';
import logger from './logger';
import { GetSkillError } from './errors';
import { getInstalledSkillsSnapshot, normalizeSkillIndexKey } from './state';
import { ensureDirectoryExists } from './system';
import { compareVersions } from './version';
import type {
    FetchIndexOptions,
    InstalledSkillSnapshot,
    RequestOptions,
    RequestResponse,
    SearchOptions,
    SearchPage,
    SearchSkill,
    SkillIndexEntry,
    SkillsIndexMeta,
    SkillsIndexPayload
} from './types';

export { normalizeSkillIndexKey } from './state';

/**
 * 下载/重定向的可信来源判定：完全同源，或索引站点的子域名
 * （如 getskill.bot 的包存储子域 zip.getskill.bot）。
 * 子域名必须协议与端口一致，防 HTTPS→HTTP 降级或换端口绕过；
 * 以 `.` 为边界匹配后缀，防 evilindex.example.com 之类的形似域名。
 */
function isTrustedPackageOrigin(target: URL, base: URL): boolean {
    if (target.origin === base.origin) {
        return true;
    }
    return (
        target.protocol === base.protocol &&
        target.port === base.port &&
        target.hostname.endsWith(`.${base.hostname}`)
    );
}

/**
 * H7：重定向目标同样必须满足与索引源的同源策略（含可信子域名），
 * 防止恶意/被篡改的服务器用 302 跳转绕过 assertPackageUrlAllowed 的跨域拒绝。
 * GETSKILL_ALLOW_CROSS_ORIGIN=1 时与直连下载一样放行。
 */
function assertRedirectOriginAllowed(newUrl: string): void {
    const target = new URL(newUrl);
    const base = new URL(getBaseUrl());
    if (
        !isTrustedPackageOrigin(target, base) &&
        process.env.GETSKILL_ALLOW_CROSS_ORIGIN !== '1'
    ) {
        throw new Error(
            `Refusing cross-origin redirect (${target.origin}, index origin ${base.origin}); set GETSKILL_ALLOW_CROSS_ORIGIN=1 to allow`
        );
    }
}

/**
 * CLI 专用 User-Agent：getskill.bot 的下载统计据此把 CLI 安装识别为 cli 来源
 * （区别于浏览器 web 与 Agent/脚本 agent）。版本取自 package.json（dist 与 tsx 两种布局）。
 */
let cliUserAgentCache: string | null = null;
function getCliUserAgent(): string {
    if (cliUserAgentCache) {
        return cliUserAgentCache;
    }
    let version = '0';
    const candidatePaths = [
        path.join(__dirname, 'package.json'),
        path.resolve(__dirname, '..', 'package.json'),
        path.resolve(__dirname, '..', '..', 'package.json')
    ];
    for (const packageJsonPath of candidatePaths) {
        try {
            if (!fs.existsSync(packageJsonPath)) {
                continue;
            }
            const pkg = JSON.parse(
                fs.readFileSync(packageJsonPath, 'utf8')
            ) as {
                name?: string;
                version?: string;
            };
            if (pkg.name === '@workskills/getskill' && pkg.version) {
                version = pkg.version;
                break;
            }
        } catch {
            // 读取失败不阻塞网络请求，退回 version 0
        }
    }
    cliUserAgentCache = `getskill-cli/${version} (+https://getskill.bot)`;
    return cliUserAgentCache;
}

export function request(
    url: string,
    options: RequestOptions = {},
    redirectCount = 0
): Promise<RequestResponse> {
    const MAX_REDIRECTS = 5;

    return new Promise((resolve, reject) => {
        if (redirectCount >= MAX_REDIRECTS) {
            reject(new Error(`Too many redirects (${MAX_REDIRECTS})`));
            return;
        }

        let urlObj: URL;
        try {
            urlObj = new URL(url);
        } catch {
            reject(new Error(`Invalid URL: ${url}`));
            return;
        }

        const protocol = urlObj.protocol === 'https:' ? https : http;
        const reqOptions: http.RequestOptions = {
            hostname: urlObj.hostname,
            port: urlObj.port,
            path: urlObj.pathname + urlObj.search,
            method: options.method || 'GET',
            headers: {
                'user-agent': getCliUserAgent(),
                ...(options.headers || {})
            },
            timeout: options.timeout || getRequestTimeoutMs()
        };

        const req = protocol.request(reqOptions, (res) => {
            const statusCode = res.statusCode ?? 0;
            if (
                options.followRedirects !== false &&
                [301, 302, 303, 307, 308].includes(statusCode)
            ) {
                const locationHeader = res.headers.location;
                const redirectUrl = Array.isArray(locationHeader)
                    ? locationHeader[0]
                    : locationHeader;

                if (!redirectUrl) {
                    reject(
                        new Error(
                            `Redirect location header missing (${statusCode})`
                        )
                    );
                    return;
                }

                let newUrl: string;
                try {
                    newUrl = new URL(redirectUrl, url).toString();
                } catch {
                    reject(new Error(`Invalid redirect URL: ${redirectUrl}`));
                    return;
                }

                // H6：拒绝 HTTPS→HTTP 降级重定向（防中间人篡改技能包）
                if (
                    urlObj.protocol === 'https:' &&
                    new URL(newUrl).protocol === 'http:'
                ) {
                    res.resume();
                    reject(
                        new Error(
                            `Refusing HTTPS to HTTP downgrade redirect: ${newUrl}`
                        )
                    );
                    return;
                }

                // H7：重定向目标也执行同源策略，防 302 绕过跨域拒绝
                try {
                    assertRedirectOriginAllowed(newUrl);
                } catch (error) {
                    res.resume();
                    reject(error);
                    return;
                }

                res.resume();
                request(newUrl, options, redirectCount + 1)
                    .then(resolve)
                    .catch(reject);
                return;
            }

            const chunks: Buffer[] = [];
            let receivedBytes = 0;

            res.on('data', (chunk: Buffer | string) => {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                receivedBytes += buf.length;
                // H5：文本响应体积上限，防异常/恶意服务器耗尽内存
                if (receivedBytes > MAX_INDEX_RESPONSE_BYTES) {
                    res.destroy();
                    reject(
                        new Error(
                            `Response body exceeds limit ${MAX_INDEX_RESPONSE_BYTES} bytes: ${url}`
                        )
                    );
                    return;
                }
                chunks.push(buf);
            });

            res.on('end', () => {
                // H7：按字节收集后统一解码，避免多字节 UTF-8 字符被 chunk 边界截断
                const data = Buffer.concat(chunks).toString('utf8');
                if (
                    (statusCode >= 200 && statusCode < 300) ||
                    options.allowNonSuccessStatus
                ) {
                    resolve({
                        statusCode,
                        headers: res.headers,
                        body: data
                    });
                    return;
                }

                reject(
                    new Error(
                        `Request failed with status code ${statusCode}: ${data.substring(0, 200)}`
                    )
                );
            });

            res.on('error', (error) => {
                reject(new Error(`Response error: ${error.message}`));
            });
        });

        req.on('error', (error: NodeJS.ErrnoException) => {
            if (error.code === 'ECONNREFUSED') {
                reject(new Error(`Connection refused: ${urlObj.hostname}`));
            } else if (error.code === 'ENOTFOUND') {
                reject(new Error(`Host not found: ${urlObj.hostname}`));
            } else if (
                error.code === 'ETIMEDOUT' ||
                error.code === 'ESOCKETTIMEDOUT'
            ) {
                reject(new Error(`Request timeout: ${url}`));
            } else {
                reject(new Error(`Network error: ${error.message}`));
            }
        });

        req.on('timeout', () => {
            req.destroy();
            reject(new Error(`Request timeout after ${reqOptions.timeout}ms`));
        });

        if (options.body) {
            req.write(options.body);
        }

        req.end();
    });
}

export function downloadFile(
    url: string,
    destPath: string,
    redirectCount = 0
): Promise<number> {
    const MAX_REDIRECTS = 5;

    return new Promise((resolve, reject) => {
        if (redirectCount >= MAX_REDIRECTS) {
            reject(new Error(`Too many redirects (${MAX_REDIRECTS})`));
            return;
        }

        let urlObj: URL;
        try {
            urlObj = new URL(url);
        } catch {
            reject(new Error(`Invalid URL: ${url}`));
            return;
        }

        const protocol = urlObj.protocol === 'https:' ? https : http;
        const reqOptions: http.RequestOptions = {
            hostname: urlObj.hostname,
            port: urlObj.port,
            path: urlObj.pathname + urlObj.search,
            method: 'GET',
            headers: { 'user-agent': getCliUserAgent() },
            timeout: getRequestTimeoutMs()
        };

        const req = protocol.request(reqOptions, (res) => {
            const statusCode = res.statusCode ?? 0;

            if ([301, 302, 303, 307, 308].includes(statusCode)) {
                const locationHeader = res.headers.location;
                const redirectUrl = Array.isArray(locationHeader)
                    ? locationHeader[0]
                    : locationHeader;

                res.resume();

                if (!redirectUrl) {
                    reject(
                        new Error(
                            `Redirect location header missing (${statusCode})`
                        )
                    );
                    return;
                }

                let newUrl: string;
                try {
                    newUrl = new URL(redirectUrl, url).toString();
                } catch {
                    reject(new Error(`Invalid redirect URL: ${redirectUrl}`));
                    return;
                }

                // H6：拒绝 HTTPS→HTTP 降级重定向（防中间人篡改技能包）
                if (
                    urlObj.protocol === 'https:' &&
                    new URL(newUrl).protocol === 'http:'
                ) {
                    reject(
                        new Error(
                            `Refusing HTTPS to HTTP downgrade redirect: ${newUrl}`
                        )
                    );
                    return;
                }

                // H7：重定向目标也执行同源策略，防 302 绕过跨域拒绝
                try {
                    assertRedirectOriginAllowed(newUrl);
                } catch (error) {
                    reject(error);
                    return;
                }

                downloadFile(newUrl, destPath, redirectCount + 1)
                    .then(resolve)
                    .catch(reject);
                return;
            }

            if (statusCode < 200 || statusCode >= 300) {
                res.resume();
                reject(
                    new Error(
                        `Request failed with status code ${statusCode}: ${url}`
                    )
                );
                return;
            }

            let receivedBytes = 0;
            const fileStream = fs.createWriteStream(destPath);

            res.on('data', (chunk: Buffer | string) => {
                receivedBytes += Buffer.byteLength(chunk);
                // H5：下载体积上限，超限立即中断并清理半成品文件
                if (receivedBytes > MAX_DOWNLOAD_BYTES) {
                    res.destroy();
                    fileStream.destroy();
                    fs.rmSync(destPath, { force: true });
                    reject(
                        new Error(
                            `Skill package exceeds download limit ${MAX_DOWNLOAD_BYTES} bytes: ${url}`
                        )
                    );
                }
            });

            res.on('error', (error) => {
                fileStream.destroy();
                fs.rmSync(destPath, { force: true });
                reject(new Error(`Response error: ${error.message}`));
            });

            fileStream.on('error', (error) => {
                res.destroy();
                fs.rmSync(destPath, { force: true });
                reject(new Error(`Write file error: ${error.message}`));
            });

            fileStream.on('finish', () => {
                fileStream.close(() => resolve(receivedBytes));
            });

            res.pipe(fileStream);
        });

        req.on('error', (error: NodeJS.ErrnoException) => {
            fs.rmSync(destPath, { force: true });
            if (error.code === 'ECONNREFUSED') {
                reject(new Error(`Connection refused: ${urlObj.hostname}`));
            } else if (error.code === 'ENOTFOUND') {
                reject(new Error(`Host not found: ${urlObj.hostname}`));
            } else if (
                error.code === 'ETIMEDOUT' ||
                error.code === 'ESOCKETTIMEDOUT'
            ) {
                reject(new Error(`Request timeout: ${url}`));
            } else {
                reject(new Error(`Network error: ${error.message}`));
            }
        });

        req.on('timeout', () => {
            req.destroy();
            fs.rmSync(destPath, { force: true });
            reject(
                new Error(
                    `Request timeout after ${getRequestTimeoutMs()}ms: ${url}`
                )
            );
        });

        req.end();
    });
}

/** 旧式固定索引路径：仅用于无 manifest.json 的旧式源；有 manifest 的站点使用其声明的版本化路径（/v/<hash>/skills.json）。 */
export function getSkillsIndexUrl(): string {
    return `${getBaseUrl()}/data/skills.json`;
}

/** 最近一次 fetchSkillsIndex 实际使用的索引地址（尚未抓取过时为 null）。 */
let lastResolvedIndexUrl: string | null = null;

/** 展示用实际索引地址（帮助/搜索无结果指引）：优先 manifest 解析出的版本化路径，尚未抓取时回退旧式固定路径。 */
export function getResolvedSkillsIndexUrl(): string {
    return lastResolvedIndexUrl ?? getSkillsIndexUrl();
}

export function getSkillPackageUrl(entry: SkillIndexEntry): string {
    const file = (entry.file || '').trim();
    if (!file) {
        return `${getBaseUrl()}/skills/${encodeURIComponent(entry.id)}.zip`;
    }

    if (/^https?:\/\//i.test(file)) {
        return file;
    }

    return `${getBaseUrl()}/${file.replace(/^\/+/, '')}`;
}

/**
 * H6：下载前的地址策略校验。
 * - 技能包地址与索引源不同源（且非其子域名）时默认拒绝（GETSKILL_ALLOW_CROSS_ORIGIN=1 可放行）；
 * - 非本机回环地址的明文 HTTP 下载给出告警。
 * search/show 仅展示 URL 不受影响，只有真正下载时调用。
 */
export function assertPackageUrlAllowed(url: string): void {
    let target: URL;
    try {
        target = new URL(url);
    } catch {
        throw new GetSkillError(
            'NETWORK_ERROR',
            `Invalid skill package URL: ${url}`
        );
    }

    const base = new URL(getBaseUrl());
    if (
        !isTrustedPackageOrigin(target, base) &&
        process.env.GETSKILL_ALLOW_CROSS_ORIGIN !== '1'
    ) {
        throw new GetSkillError(
            'NETWORK_ERROR',
            `Skill package URL is cross-origin (${target.origin}, index source is ${base.origin}); download refused by default. If you trust this source, set GETSKILL_ALLOW_CROSS_ORIGIN=1 and retry`
        );
    }

    if (
        target.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '::1', '[::1]'].includes(target.hostname)
    ) {
        logger.warn(
            `The skill package will be downloaded over plain HTTP (${target.origin}); content could be tampered with in transit. Prefer an HTTPS index source`
        );
    }
}

interface CachedSkillsIndex {
    baseUrl: string;
    fetchedAt: string;
    /**
     * 下载时站点 manifest.json 的内容哈希；无 manifest 的源为 null。
     * 新版存于独立的 skills-hash.json；旧版 skills-index.json 内嵌此字段（只读兼容）。
     */
    hash: string | null;
    skills: SkillIndexEntry[];
}

/** 本进程内是否已下载过索引（仅无 manifest 的旧式源使用），避免 update --all 逐个技能重复强制刷新。 */
let indexDownloadedInProcess = false;

/** 全量索引数据缓存文件（内容为站点 skills.json 的 skills 数组）。 */
export function getSkillsIndexCacheFilePath(): string {
    return path.join(getSkillsCacheDirectory(), 'skills.json');
}

/** 索引哈希记录文件：存储 skills.json 对应的站点 manifest 哈希。 */
export function getSkillsIndexHashFilePath(): string {
    return path.join(getSkillsCacheDirectory(), 'skills-hash.json');
}

/** 旧版（哈希内嵌）的索引缓存文件：只读兼容，新写入成功后删除。 */
function getLegacySkillsIndexCacheFilePath(): string {
    return path.join(getSkillsCacheDirectory(), 'skills-index.json');
}

function parseIndexCacheFile(file: string): CachedSkillsIndex | null {
    if (!fs.existsSync(file)) {
        return null;
    }

    try {
        const parsed = JSON.parse(
            fs.readFileSync(file, 'utf8')
        ) as Partial<CachedSkillsIndex>;

        if (
            !parsed ||
            parsed.baseUrl !== getBaseUrl() ||
            typeof parsed.fetchedAt !== 'string' ||
            !Number.isFinite(Date.parse(parsed.fetchedAt)) ||
            !Array.isArray(parsed.skills)
        ) {
            return null;
        }

        return {
            baseUrl: parsed.baseUrl,
            fetchedAt: parsed.fetchedAt,
            hash: typeof parsed.hash === 'string' ? parsed.hash : null,
            skills: parsed.skills
        } as CachedSkillsIndex;
    } catch {
        return null;
    }
}

/** 读取 skills-hash.json 中的哈希记录（baseUrl 不匹配或文件无效时视为无哈希）。 */
function readSkillsIndexHash(): string | null {
    const hashFile = getSkillsIndexHashFilePath();
    if (!fs.existsSync(hashFile)) {
        return null;
    }

    try {
        const parsed = JSON.parse(fs.readFileSync(hashFile, 'utf8')) as {
            baseUrl?: unknown;
            hash?: unknown;
        };
        if (
            !parsed ||
            parsed.baseUrl !== getBaseUrl() ||
            typeof parsed.hash !== 'string' ||
            !parsed.hash.trim()
        ) {
            return null;
        }
        return parsed.hash;
    } catch {
        return null;
    }
}

function readSkillsIndexCache(): CachedSkillsIndex | null {
    const cache = parseIndexCacheFile(getSkillsIndexCacheFilePath());
    if (cache) {
        return { ...cache, hash: readSkillsIndexHash() };
    }
    // 兼容旧版 skills-index.json（哈希内嵌在缓存文件中）
    return parseIndexCacheFile(getLegacySkillsIndexCacheFilePath());
}

function writeSkillsIndexCache(
    skills: SkillIndexEntry[],
    hash: string | null
): void {
    try {
        const cacheFile = getSkillsIndexCacheFilePath();
        const hashFile = getSkillsIndexHashFilePath();
        ensureDirectoryExists(path.dirname(cacheFile));
        const fetchedAt = new Date().toISOString();
        // 原子写：先写临时文件再 rename，避免并发读到半截 JSON
        const writeAtomic = (file: string, payload: unknown): void => {
            const tempFile = `${file}.tmp-${process.pid}`;
            fs.writeFileSync(
                tempFile,
                JSON.stringify(payload, null, 2),
                'utf8'
            );
            fs.renameSync(tempFile, file);
        };
        writeAtomic(cacheFile, { baseUrl: getBaseUrl(), fetchedAt, skills });
        writeAtomic(hashFile, { baseUrl: getBaseUrl(), fetchedAt, hash });
        // 迁移：新文件写入成功后清理旧版 skills-index.json，避免新旧并存
        const legacyFile = getLegacySkillsIndexCacheFilePath();
        if (fs.existsSync(legacyFile)) {
            fs.rmSync(legacyFile, { force: true });
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(
            `Failed to write the skills index cache (this does not affect the current result): ${message}`
        );
    }
}

/** 最近一次 fetchSkillsIndex 的来源与新鲜度（供 JSON 信封输出）。 */
let lastIndexMeta: SkillsIndexMeta = {
    fetched_at: null,
    source: 'none',
    stale: false,
    hash: null
};

export function getSkillsIndexMeta(): SkillsIndexMeta {
    return { ...lastIndexMeta };
}

/** 只读查看本地索引缓存（status 命令使用，不触发下载）。 */
export function peekSkillsIndexCache(): {
    fetched_at: string;
    skill_count: number;
    stale: boolean;
    hash: string | null;
} | null {
    const cache = readSkillsIndexCache();
    if (!cache) {
        return null;
    }
    const ageMs = Date.now() - Date.parse(cache.fetchedAt);
    return {
        fetched_at: cache.fetchedAt,
        skill_count: cache.skills.length,
        // 有哈希的缓存以哈希为准（抓取时已验证最新），TTL 仅适用于无 manifest 的旧式源
        stale: cache.hash
            ? false
            : !(ageMs >= 0 && ageMs < SKILLS_INDEX_CACHE_TTL_MS),
        hash: cache.hash
    };
}

/** 只读读取本地索引缓存条目（did-you-mean 建议使用，不触发下载）。 */
export function readCachedIndexEntries(): SkillIndexEntry[] | null {
    return readSkillsIndexCache()?.skills ?? null;
}

/** 删除本地索引缓存并重置进程内刷新标记（clean / 测试使用）。 */
export function clearSkillsIndexCache(): void {
    indexDownloadedInProcess = false;
    lastResolvedIndexUrl = null;
    lastIndexMeta = {
        fetched_at: null,
        source: 'none',
        stale: false,
        hash: null
    };
    [
        getSkillsIndexCacheFilePath(),
        getSkillsIndexHashFilePath(),
        getLegacySkillsIndexCacheFilePath()
    ].forEach((file) => {
        if (fs.existsSync(file)) {
            fs.rmSync(file, { force: true });
        }
    });
}

async function downloadSkillsIndex(
    url: string = getSkillsIndexUrl()
): Promise<SkillIndexEntry[]> {
    const response = await request(url, { timeout: getRequestTimeoutMs() });

    if (!response.body || response.body.trim() === '') {
        throw new Error(
            'Skills index is empty: the server returned an empty response'
        );
    }

    // 拒绝 SPA fallback / 错误页 HTML（如站点已不再提供该路径时返回的首页）
    const head = response.body.trimStart().slice(0, 200).toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) {
        throw new Error(
            `Skills index endpoint returned HTML instead of JSON (${url}); the path does not exist on this site (SPA fallback)`
        );
    }

    let parsed: SkillsIndexPayload;
    try {
        parsed = JSON.parse(response.body) as SkillsIndexPayload;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to parse the skills index JSON: ${message}`);
    }

    if (!parsed || !Array.isArray(parsed.skills)) {
        throw new Error('Invalid skills index format: missing skills array');
    }

    return parsed.skills.filter(
        (entry) =>
            entry &&
            typeof entry.id === 'string' &&
            entry.id.trim() !== '' &&
            typeof entry.file === 'string' &&
            entry.file.trim() !== ''
    );
}

/** manifest.json 探测结果：ok=可用；missing=站点未提供（回退 TTL 旧逻辑）；unreachable=网络不可达（离线回退缓存）。 */
type IndexManifestResult =
    | { kind: 'ok'; hash: string; skillsPath: string | null }
    | { kind: 'missing' }
    | { kind: 'unreachable' };

/**
 * 探测站点 manifest.json（约 1KB，含内容哈希与版本化索引路径）。
 * 永不抛异常；超时取 INDEX_MANIFEST_TIMEOUT_MS 与全局超时的较小值，
 * 保证离线时不会让用户等待完整的网络超时。
 */
async function fetchIndexManifest(): Promise<IndexManifestResult> {
    const url = `${getBaseUrl()}/manifest.json`;
    let response;
    try {
        response = await request(url, {
            timeout: Math.min(getRequestTimeoutMs(), INDEX_MANIFEST_TIMEOUT_MS),
            // 404 需要按状态码区分“站点未提供 manifest”与“网络不可达”
            allowNonSuccessStatus: true
        });
    } catch {
        return { kind: 'unreachable' };
    }

    if (response.statusCode === 404 || response.statusCode === 410) {
        return { kind: 'missing' };
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
        return { kind: 'unreachable' };
    }

    try {
        const parsed = JSON.parse(response.body) as {
            hash?: unknown;
            skills?: unknown;
        };
        if (!parsed || typeof parsed.hash !== 'string' || !parsed.hash.trim()) {
            return { kind: 'missing' };
        }
        return {
            kind: 'ok',
            hash: parsed.hash.trim(),
            skillsPath:
                typeof parsed.skills === 'string' && parsed.skills.trim()
                    ? parsed.skills.trim()
                    : null
        };
    } catch {
        return { kind: 'missing' };
    }
}

/** manifest 中的索引路径解析：相对路径拼接 base-url；绝对地址执行与技能包相同的同源策略。 */
function resolveManifestIndexUrl(skillsPath: string | null): string {
    if (!skillsPath) {
        return getSkillsIndexUrl();
    }
    if (/^https?:\/\//i.test(skillsPath)) {
        assertPackageUrlAllowed(skillsPath);
        return skillsPath;
    }
    return `${getBaseUrl()}/${skillsPath.replace(/^\/+/, '')}`;
}

/**
 * 获取技能索引：
 * - 站点提供 manifest.json 时按内容哈希判断——哈希与本地缓存一致则不下载
 *   （无论缓存多久、是否 forceRefresh），哈希变化才下载版本化索引；
 * - manifest 网络不可达且存在缓存时直接回退缓存（离线可用）；
 * - 站点未提供 manifest（404/无效）时回退旧式 TTL（1 天）逻辑；
 * - 下载失败但存在旧缓存时回退到旧缓存。
 */
export async function fetchSkillsIndex(
    options: FetchIndexOptions = {}
): Promise<SkillIndexEntry[]> {
    const cache = readSkillsIndexCache();
    const manifest = await fetchIndexManifest();

    if (manifest.kind === 'ok') {
        if (cache && cache.hash === manifest.hash) {
            lastResolvedIndexUrl = resolveManifestIndexUrl(manifest.skillsPath);
            logger.debug(
                `Index hash unchanged (${manifest.hash}); using local cache: ${getSkillsIndexCacheFilePath()}`
            );
            lastIndexMeta = {
                fetched_at: cache.fetchedAt,
                source: 'cache',
                stale: false,
                hash: manifest.hash
            };
            return cache.skills;
        }

        try {
            const indexUrl = resolveManifestIndexUrl(manifest.skillsPath);
            let skills: SkillIndexEntry[];
            try {
                skills = await downloadSkillsIndex(indexUrl);
                lastResolvedIndexUrl = indexUrl;
            } catch (error) {
                // 版本化路径不存在（404/410）时再尝试一次旧式固定路径；其他错误不重试
                const message =
                    error instanceof Error ? error.message : String(error);
                if (
                    !manifest.skillsPath ||
                    !/status code (404|410)/.test(message)
                ) {
                    throw error;
                }
                skills = await downloadSkillsIndex();
                lastResolvedIndexUrl = getSkillsIndexUrl();
            }
            // --dry-run 预演承诺“不写任何文件”，只读模式下不落盘缓存
            if (options.noCacheWrite !== true) {
                writeSkillsIndexCache(skills, manifest.hash);
            }
            indexDownloadedInProcess = true;
            lastIndexMeta = {
                fetched_at: new Date().toISOString(),
                source: 'remote',
                stale: false,
                hash: manifest.hash
            };
            return skills;
        } catch (error) {
            if (cache) {
                const message =
                    error instanceof Error ? error.message : String(error);
                logger.warn(
                    `Skills index download failed; falling back to local cache (${cache.fetchedAt}): ${message}`
                );
                lastIndexMeta = {
                    fetched_at: cache.fetchedAt,
                    source: 'stale-cache',
                    stale: true,
                    hash: cache.hash
                };
                return cache.skills;
            }
            throw new GetSkillError(
                'NETWORK_ERROR',
                error instanceof Error ? error.message : String(error)
            );
        }
    }

    if (manifest.kind === 'unreachable' && cache) {
        logger.warn(
            `manifest.json is unreachable; using the local index cache (${cache.fetchedAt}), which may be out of date`
        );
        lastIndexMeta = {
            fetched_at: cache.fetchedAt,
            source: 'stale-cache',
            stale: true,
            hash: cache.hash
        };
        return cache.skills;
    }

    // 旧式源（无 manifest）：保留 TTL 逻辑
    const cacheAgeMs = cache
        ? Date.now() - Date.parse(cache.fetchedAt)
        : Number.POSITIVE_INFINITY;
    const cacheFresh =
        Boolean(cache) &&
        cacheAgeMs >= 0 &&
        cacheAgeMs < SKILLS_INDEX_CACHE_TTL_MS;
    const mustRefresh =
        options.forceRefresh === true && !indexDownloadedInProcess;

    if (cache && cacheFresh && !mustRefresh) {
        lastResolvedIndexUrl = getSkillsIndexUrl();
        logger.debug(
            `Using local skills index cache: ${getSkillsIndexCacheFilePath()} (${cache?.fetchedAt})`
        );
        lastIndexMeta = {
            fetched_at: cache.fetchedAt,
            source: 'cache',
            stale: false,
            hash: null
        };
        return cache.skills;
    }

    try {
        lastResolvedIndexUrl = getSkillsIndexUrl();
        const skills = await downloadSkillsIndex();
        // --dry-run 预演承诺“不写任何文件”，只读模式下不落盘缓存
        if (options.noCacheWrite !== true) {
            writeSkillsIndexCache(skills, null);
        }
        indexDownloadedInProcess = true;
        lastIndexMeta = {
            fetched_at: new Date().toISOString(),
            source: 'remote',
            stale: false,
            hash: null
        };
        return skills;
    } catch (error) {
        if (cache) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.warn(
                `Skills index download failed; falling back to local cache (${cache.fetchedAt}): ${message}`
            );
            lastIndexMeta = {
                fetched_at: cache.fetchedAt,
                source: 'stale-cache',
                stale: true,
                hash: cache.hash
            };
            return cache.skills;
        }
        throw new GetSkillError(
            'NETWORK_ERROR',
            error instanceof Error ? error.message : String(error)
        );
    }
}

/** 关键词分词（空格分隔），每个词都必须命中某个字段（AND 语义）。 */
export function matchIndexEntries(
    entries: SkillIndexEntry[],
    keyword: string
): SkillIndexEntry[] {
    if (!Array.isArray(entries) || entries.length === 0) {
        return [];
    }

    const tokens = (keyword || '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
    if (tokens.length === 0) {
        return [];
    }

    return entries.filter((entry) => {
        const haystacks = [
            entry.id,
            entry.name,
            entry.description,
            entry.category || '',
            entry.author || '',
            ...(Array.isArray(entry.tags) ? entry.tags : [])
        ]
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.toLowerCase());

        return tokens.every((token) =>
            haystacks.some((value) => value.includes(token))
        );
    });
}

export function filterIndexByKeyword(
    entries: SkillIndexEntry[],
    keyword: string,
    limit = 20,
    page = 1
): SkillIndexEntry[] {
    const matched = matchIndexEntries(entries, keyword);
    const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 20;
    const safePage = Number.isFinite(page) && page > 0 ? page : 1;
    const start = (safePage - 1) * safeLimit;

    return matched.slice(start, start + safeLimit);
}

export function mapIndexEntryToSearchSkill(
    entry: SkillIndexEntry
): SearchSkill {
    const downloadUrl = getSkillPackageUrl(entry);

    return {
        name: entry.name || entry.id,
        full_name: entry.id,
        description: entry.description || '',
        html_url: `${getBaseUrl()}/skill.html?id=${encodeURIComponent(entry.id)}`,
        git_url: downloadUrl,
        clone_url: downloadUrl,
        download_url: downloadUrl,
        version: entry.version || 'unknown',
        category: entry.category || '',
        author: entry.author || '',
        size: typeof entry.size === 'number' ? entry.size : 0,
        installed: false,
        installed_version: null,
        suggested_action: 'install'
    };
}

/**
 * 从给定索引条目中离线匹配技能（与 findSkillIndexEntry 同语义：
 * 归一化 id/name 匹配，多个不同 id 时抛 AMBIGUOUS_SKILL）。
 * 供已拉取索引的调用方（update --all / dry-run 预演）复用，避免重复网络探测。
 */
export function matchSkillIndexEntry(
    entries: SkillIndexEntry[],
    skillName: string
): SkillIndexEntry | null {
    if (!skillName || typeof skillName !== 'string') {
        return null;
    }

    const normalized = normalizeSkillIndexKey(skillName);
    if (!normalized) {
        return null;
    }

    const matches = entries.filter(
        (entry) =>
            normalizeSkillIndexKey(entry.id) === normalized ||
            normalizeSkillIndexKey(entry.name || '') === normalized
    );

    const distinctIds = [...new Set(matches.map((entry) => entry.id))];
    if (distinctIds.length > 1) {
        throw new GetSkillError(
            'AMBIGUOUS_SKILL',
            `Skill name "${skillName}" matches multiple distinct skills: ${distinctIds.join(', ')}. Retry with the full skill id`
        );
    }

    return matches[0] || null;
}

export async function findSkillIndexEntry(
    skillName: string,
    options: FetchIndexOptions = {}
): Promise<SkillIndexEntry | null> {
    const entries = await fetchSkillsIndex(options);
    return matchSkillIndexEntry(entries, skillName);
}

/**
 * 拉取站点上的 SKILL.md 预览（`<base-url>/skills/<id>/SKILL.md`）。
 * 技能不存在或站点未提供该文件时返回 null，不抛异常。
 */
export async function fetchSkillMarkdown(
    skillName: string,
    resolvedEntry?: SkillIndexEntry
): Promise<string | null> {
    // 调用方已解析 entry 时直接复用，避免 show 流程二次探测 manifest
    let entry = resolvedEntry
        ? matchSkillIndexEntry([resolvedEntry], skillName)
        : null;
    if (!entry) {
        entry = await findSkillIndexEntry(skillName);
    }
    if (!entry) {
        return null;
    }

    const url = `${getBaseUrl()}/skills/${encodeURIComponent(entry.id)}/SKILL.md`;
    try {
        const response = await request(url, {
            timeout: Math.min(getRequestTimeoutMs(), 15_000)
        });
        // 拒绝 SPA fallback / 错误页 HTML 被当成 SKILL.md
        const head = response.body.trimStart().slice(0, 200).toLowerCase();
        if (head.startsWith('<!doctype') || head.startsWith('<html')) {
            return null;
        }
        return response.body;
    } catch {
        return null;
    }
}

/**
 * 搜索并返回分页元数据（total/page/limit/has_more），
 * 与 index 命令的 JSON 契约对称。
 */
export async function searchSkillsPage(
    keyword: string,
    options: SearchOptions = {}
): Promise<SearchPage> {
    if (!keyword || typeof keyword !== 'string' || !keyword.trim()) {
        throw new GetSkillError(
            'INVALID_ARGS',
            'Search failed: invalid keyword'
        );
    }

    const { page = 1, limit = 20 } = options;
    const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 20;
    const safePage = Number.isFinite(page) && page > 0 ? page : 1;

    try {
        const entries = await fetchSkillsIndex();
        const matched = matchIndexEntries(entries, keyword);
        const start = (safePage - 1) * safeLimit;
        const pageItems = matched.slice(start, start + safeLimit);

        const installedByKey = new Map<string, InstalledSkillSnapshot>();
        getInstalledSkillsSnapshot().forEach((item) => {
            installedByKey.set(normalizeSkillIndexKey(item.skillName), item);
            installedByKey.set(
                normalizeSkillIndexKey(item.localSkillName),
                item
            );
        });

        const results = pageItems.map((entry) => {
            const skill = mapIndexEntryToSearchSkill(entry);
            const local =
                installedByKey.get(normalizeSkillIndexKey(entry.id)) ||
                installedByKey.get(normalizeSkillIndexKey(entry.name || '')) ||
                null;

            skill.installed = Boolean(local);
            skill.installed_version = local?.version ?? null;
            skill.suggested_action = !local
                ? 'install'
                : local.version &&
                    compareVersions(local.version, entry.version || '0') >= 0
                  ? 'skip'
                  : 'update';
            return skill;
        });

        return {
            results,
            total: matched.length,
            page: safePage,
            limit: safeLimit,
            has_more: start + pageItems.length < matched.length
        };
    } catch (error) {
        if (error instanceof GetSkillError) {
            throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        let friendly: string;

        if (message.includes('Host not found')) {
            friendly =
                'Search failed: cannot reach the server; check your network or the API URL configuration';
        } else if (message.includes('timeout')) {
            friendly = 'Search failed: request timed out; try again later';
        } else if (message.includes('Connection refused')) {
            friendly =
                'Search failed: connection refused; check that the API URL is correct';
        } else if (message.includes('status code')) {
            friendly = `Search failed: server returned an error (${message})`;
        } else {
            friendly = `Search failed: ${message}`;
        }

        logger.error(friendly);
        // 抛出带错误码的异常，让调用方区分“搜索失败”与“无匹配结果”
        throw new GetSkillError('NETWORK_ERROR', friendly);
    }
}

export async function searchSkills(
    keyword: string,
    options: SearchOptions = {}
): Promise<SearchSkill[]> {
    const page = await searchSkillsPage(keyword, options);
    return page.results;
}
