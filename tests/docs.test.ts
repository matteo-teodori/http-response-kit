/**
 * Every TypeScript block of the documentation compiles, against the sources and the real
 * types of the frameworks. The names that a block takes for granted (`app`, `logger`...) are
 * declared for it below. Anything else that fails here fails for whoever pastes the block.
 * The texts around the blocks are whole, and their links lead somewhere.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// `/` in paths and `\n` at the end of lines, on Windows too: the patterns below expect them.
const root = resolve(__dirname, '..').replaceAll('\\', '/');
const read = (path: string) => readFileSync(`${root}/${path}`, 'utf8').replaceAll('\r\n', '\n');

const kit = `import('http-response-kit').ResponseKit`;
const api = `import('http-response-kit').BoundApi`;
const TAKEN_FOR_GRANTED: Record<string, string> = {
    HttpError: `import { HttpError } from 'http-response-kit';`,
    createApi: `import { createApi } from 'http-response-kit';`,
    createErrorCatalog: `import { createErrorCatalog } from 'http-response-kit';`,
    createResponseKit: `import { createResponseKit } from 'http-response-kit';`,
    mapSystemError: `import { mapSystemError } from 'http-response-kit';`,
    toProblem: `import { toProblem, PROBLEM_CONTENT_TYPE } from 'http-response-kit';`,
    HttpErrorCode: `import { HttpErrorCode } from 'http-response-kit';`,
    schemas: `import { schemas } from 'http-response-kit/schemas';`,
    api: `declare const api: ${kit};`,
    kit: `declare const kit: ${kit};`,
    expressErrors: `declare const expressErrors: ${api}['express'];`,
    fastifyErrors: `declare const fastifyErrors: ${api}['fastify'];`,
    app: `declare const app: import('express').Express;`,
    fastifyApp: `declare const fastifyApp: import('fastify').FastifyInstance;`,
    koaApp: `declare const koaApp: import('koa');`,
    honoApp: `declare const honoApp: import('hono').Hono;`,
    req: `declare const req: import('express').Request & { id: string };`,
    res: `declare const res: import('express').Response;`,
    reply: `declare const reply: import('fastify').FastifyReply;`,
    ctx: `declare const ctx: import('koa').Context;`,
    c: `declare const c: import('hono').Context;`,
    err: `declare const err: import('http-response-kit').HttpError;`,
    logger: `declare const logger: { error(details: object): void; info(details: object): void };`,
    user: `declare const user: { id: number };`,
    users: `declare const users: Array<{ id: number }>;`,
    items: `declare const items: Array<{ id: number }>;`,
    rows: `declare const rows: Array<{ field: string; message: string }>;`,
    findUser: `declare function findUser(id: string): Promise<{ id: number } | undefined>;`,
    i18n: `declare const i18n: { t(key: string): string; exists(key: string): boolean };`,
    rateLimit: `declare function rateLimit(options: { handler: import('express').RequestHandler }): unknown;`,
    passport: `declare const passport: { authenticate(strategy: string, options: object): unknown };`,
    ratelimit: `declare function ratelimit(options: object): unknown;`,
    zValidator: `declare function zValidator(target: 'json', schema: unknown, hook: (result: { success: true } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } }) => void): unknown;`,
    schema: `declare const schema: unknown;`,
};
const AMBIENT = `declare module 'express-jwt' { export class UnauthorizedError extends Error {} }`;

interface Block { name: string; code: string }

/** The fenced TypeScript blocks of a text, named after the line where they start */
function blocksOf(path: string, text = read(path)): Block[] {
    return [...text.matchAll(/^( *)```(?:ts|typescript)\n([\s\S]*?)^\1```/gm)].map(({ index, 2: code = '' }) => {
        const declared = (name: string) =>
            new RegExp(`^ *(export )?((const|class|function)\\b[^=;]*|import\\b((?! from )[^;])*)\\b${name}\\b`, 'm').test(code);
        const used = (name: string) => new RegExp(`(?<![.'"\\w])${name}\\b(?!:)`).test(code);
        const prelude = Object.entries(TAKEN_FOR_GRANTED).filter(([name]) => used(name) && !declared(name)).map(([, line]) => line);
        return { name: `${path}:${text.slice(0, index).split('\n').length}`, code: [...prelude, code, 'export {};'].join('\n') };
    });
}

const sources = readdirSync(`${root}/src`, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
const blocks = [
    ...['README.md', 'skills/http-response-kit/SKILL.md', 'skills/http-response-kit/references/api.md'].flatMap((path) => blocksOf(path)),
    // The examples in TSDoc: the same blocks, once the comment marks are gone.
    ...sources.flatMap((file) => blocksOf(`src/${file}`, read(`src/${file}`).replace(/^ *\* ?/gm, ''))),
];

/** One file for each block, where the packages of the frameworks resolve and git does not look */
const folder = `${root}/node_modules/.cache/docs`;
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
blocks.forEach(({ code }, i) => { writeFileSync(`${folder}/block-${i}.ts`, code); });
writeFileSync(`${folder}/ambient.d.ts`, AMBIENT);
writeFileSync(`${folder}/tsconfig.json`, JSON.stringify({
    extends: `${root}/tsconfig.json`,
    compilerOptions: { rootDir: root, noEmit: true, noUnusedLocals: false, noUnusedParameters: false, noImplicitReturns: false },
    include: ['*.ts'],
    exclude: [],
}));

// The command and not the API, which changes with the major versions of TypeScript.
const tsc = spawnSync(process.execPath, [`${root}/node_modules/typescript/bin/tsc`, '-p', folder, '--pretty', 'false'], { encoding: 'utf8' });
/** `.../block-3.ts(12,5): error TS2345: ...`. The lines that follow are indented. */
const errors = tsc.stdout.split(/\r?\n(?=\S)/).map((error) => error.trimEnd()).filter(Boolean);

describe('documentation', () => {
    it('is read by the compiler', () => {
        // One that does not start, or complains about something else, must not pass for "no errors".
        expect(tsc.stderr + errors.filter((error) => !/\/block-\d+\.ts\(/.test(error)).join('\n')).toBe('');
        expect(tsc.status === 0).toBe(errors.length === 0);
    });

    it.each(blocks.map((block, i) => ({ ...block, i })))('$name compiles', ({ code, i }) => {
        const own = errors.flatMap((error) => {
            const [, line, message] = new RegExp(`/block-${i}\\.ts\\((\\d+),\\d+\\): (.*)`, 's').exec(error) ?? [];
            return message === undefined ? [] : [`${code.split('\n')[Number(line) - 1]!.trim()}\n    ${message}`];
        });
        expect(own).toEqual([]);
    });
});

/** A text without its code, where `](` is not a link */
const proseOf = (path: string) => read(path).replace(/^( *)```[\s\S]*?^\1```/gm, '').replace(/`[^`]*`/g, (code) => code.replace(/[\][()]/g, ''));
/** The anchors that GitHub and npm give to the headings */
const anchorsOf = (path: string) =>
    [...read(path).matchAll(/^#+ (.*)$/gm)].map(([, title = '']) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-'));

describe('texts', () => {
    // Up to 2.1.0 the README ended in the middle of a link, for two releases.
    it.each([
        'README.md', 'SUPPORT.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'CHANGELOG.md', 'spec/SPEC.md',
    ])('%s: every link is whole and leads somewhere', (path) => {
        const prose = proseOf(path);
        const links = [...prose.matchAll(/\]\(([^()\s]+)\)/g)].map(([, target = '']) => target);
        expect(links).toHaveLength(prose.split('](').length - 1);
        // The changelog names our own files with whole URLs, because it is also the text of the GitHub release.
        const ours = links.map((target) => target.replace(/^https:\/\/github\.com\/matteo-teodori\/http-response-kit(\/blob\/main\/|(?=#))/, '/'));
        const broken = ours.filter((target) => !/^https?:/.test(target)).filter((target) => {
            const [file = '', anchor] = target.split('#');
            const found = file === '' ? path : file === '/' ? 'README.md' : join(file.startsWith('/') ? '.' : dirname(path), file);
            return !existsSync(`${root}/${found}`) || (anchor && !anchorsOf(found).includes(anchor));
        });
        expect(broken).toEqual([]);
    });
});
