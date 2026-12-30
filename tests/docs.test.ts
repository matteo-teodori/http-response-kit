/**
 * Every TypeScript block of the documentation compiles, against the sources and the real
 * types of the frameworks. The names that a block takes for granted (`app`, `logger`...) are
 * declared for it below. Anything else that fails here fails for whoever pastes the block.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// What TypeScript and the pattern below expect, on Windows too: `/` in paths and `\n` at the end of lines.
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
    express: `declare const express: ${api}['express'];`,
    fastify: `declare const fastify: ${api}['fastify'];`,
    app: `declare const app: import('express').Express;`,
    fastifyApp: `declare const fastifyApp: import('fastify').FastifyInstance;`,
    koaApp: `declare const koaApp: import('koa');`,
    honoApp: `declare const honoApp: import('hono').Hono;`,
    req: `declare const req: import('express').Request & { id: string };`,
    res: `declare const res: import('express').Response;`,
    reply: `declare const reply: import('fastify').FastifyReply;`,
    c: `declare const c: import('hono').Context;`,
    err: `declare const err: import('http-response-kit').HttpError;`,
    problem: `declare const problem: import('http-response-kit').ProblemDetails;`,
    logger: `declare const logger: { error(details: object): void };`,
    user: `declare const user: { id: number };`,
    users: `declare const users: Array<{ id: number }>;`,
    items: `declare const items: Array<{ id: number }>;`,
    rows: `declare const rows: Array<{ field: string; message: string }>;`,
    findUser: `declare function findUser(id: string): Promise<{ id: number } | undefined>;`,
    i18n: `declare const i18n: { t(key: string): string };`,
    omit: `declare function omit(from: object, keys: string[]): Record<string, unknown>;`,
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

/** Virtual files next to the sources, so that modules resolve as they do for them */
const files = new Map(blocks.map(({ code }, i) => [`${root}/tests/docs-block-${i}.ts`, code]));
files.set(`${root}/tests/docs-ambient.d.ts`, AMBIENT);

const { options } = ts.parseJsonConfigFileContent(JSON.parse(read('tsconfig.json')), ts.sys, root);
Object.assign(options, {
    noEmit: true,
    declaration: false,
    declarationMap: false,
    noUnusedLocals: false,
    noUnusedParameters: false,
    noImplicitReturns: false,
    paths: {
        'http-response-kit': [`${root}/src/index.ts`],
        'http-response-kit/schemas': [`${root}/src/schemas/index.ts`],
        'http-response-kit/context': [`${root}/src/context.ts`],
        'http-response-kit/*': [`${root}/src/adapters/*.ts`],
    },
});
const host = ts.createCompilerHost(options);
const { fileExists, readFile, getSourceFile } = host;
host.fileExists = (path) => files.has(path) || fileExists(path);
host.readFile = (path) => files.get(path) ?? readFile(path);
host.getSourceFile = (path, version) => {
    const code = files.get(path);
    return code === undefined ? getSourceFile(path, version) : ts.createSourceFile(path, code, version);
};
const program = ts.createProgram([...files.keys()], options, host);

describe('documentation', () => {
    it.each(blocks.map(({ name }, i) => [name, i] as const))('%s compiles', (_name, i) => {
        const file = program.getSourceFile([...files.keys()][i]!)!;
        const errors = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map(({ start = 0, messageText }) => {
            const line = file.text.slice(file.text.lastIndexOf('\n', start) + 1).split('\n')[0]!.trim();
            return `${line}\n    ${ts.flattenDiagnosticMessageText(messageText, '\n    ')}`;
        });
        expect(errors).toEqual([]);
    });
});
