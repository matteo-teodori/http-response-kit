/**
 * Spec conformance: replays spec/vectors/vectors.json against the
 * implementation. This is the same exercise a port in any other language
 * must pass to claim conformance with http-response-kit spec v1.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createResponseKit, HttpError, HttpErrorDefinitions, createErrorCatalog, SystemErrorStatusMap } from '../src';
import type { CursorPaginationInput, KitConfig, PaginationInput, ValidationIssue } from '../src';

interface VectorCase {
    name: string;
    description: string;
    method: 'error' | 'fromError' | 'problem' | 'success' | 'paginated' | 'paginatedCursor';
    config?: KitConfig;
    input: Record<string, any>;
    expected: unknown;
}

/** One row of the normative registry (SPEC section 3) */
interface StatusRow {
    status: number;
    type: string;
    title: string;
    details: string;
    retry_after?: number;
}

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
const vectors = JSON.parse(read('spec/vectors/vectors.json')) as { spec_version: string; statuses: StatusRow[]; cases: VectorCase[] };

function buildError(input: Record<string, any>): HttpError {
    if (input.validation) {
        return HttpError.validation(input.validation as ValidationIssue[]);
    }
    if (input.catalog) {
        const catalog = createErrorCatalog(input.catalog);
        const key = Object.keys(input.catalog)[0] as string;
        return catalog[key]!();
    }
    const { retryAfter, ...options } = input.options ?? {};
    return new HttpError(input.status, { ...options, retryAfter: typeof retryAfter === 'string' ? new Date(retryAfter) : retryAfter });
}

function buildUnknown(input: Record<string, any>): unknown {
    if (input.timeout) return new DOMException(input.errorMessage, 'TimeoutError'); // as AbortSignal.timeout() does
    const err = new Error(input.errorMessage) as Error & { code?: string; cause?: unknown };
    if (input.systemCode) err.code = input.systemCode;
    if (input.declaredStatus) Object.assign(err, { expose: input.declaredStatus < 500, status: input.declaredStatus });
    if (input.causeMessage) {
        let cause = new Error(input.causeMessage) as Error & { code?: string };
        if (input.causeSystemCode) cause.code = input.causeSystemCode;
        for (let depth = 1; depth < (input.causeDepth ?? 1); depth++) cause = new Error('wrapped again', { cause });
        err.cause = cause;
    }
    return err;
}

describe(`spec v${vectors.spec_version} conformance (${vectors.cases.length} vectors)`, () => {
    for (const c of vectors.cases) {
        it(`${c.name} - ${c.description}`, () => {
            const kit = createResponseKit({ includeTimestamp: false, isDevelopment: false, ...c.config });
            let actual: unknown;

            switch (c.method) {
                case 'error':
                    actual = kit.error(buildError(c.input), {
                        requestId: c.input.requestId,
                        additionalFields: c.input.additionalFields,
                    });
                    break;
                case 'fromError':
                    actual = kit.fromError(buildUnknown(c.input));
                    break;
                case 'problem':
                    actual = kit.problem(
                        c.input.errorMessage ? HttpError.fromError(buildUnknown(c.input)) : buildError(c.input),
                        c.input.problemOptions ?? {}
                    );
                    break;
                case 'success':
                    actual = kit.success(c.input);
                    break;
                case 'paginated':
                    actual = kit.paginated(c.input.data, c.input as PaginationInput);
                    break;
                case 'paginatedCursor':
                    actual = kit.paginatedCursor(c.input.data, c.input as CursorPaginationInput);
                    break;
            }

            // The JSON that a client receives, strictly: `toEqual` would let an `undefined` member pass.
            expect(JSON.parse(JSON.stringify(actual))).toStrictEqual(c.expected);
        });
    }

    it('the registry of statuses is the one implemented', () => {
        const kit = createResponseKit({ includeTimestamp: false, isDevelopment: false });
        expect(vectors.statuses.map((row) => row.status)).toEqual(Object.keys(HttpErrorDefinitions).map(Number));
        for (const { status, type, title, details, retry_after } of vectors.statuses) {
            const body = kit.error(new HttpError(status));
            expect(body.error).toEqual({ type, title, details, message: details });
            expect(body.retry_after).toBe(retry_after);
        }
    });

    it('the table of codes in section 8 is the one implemented', () => {
        const table = [...read('spec/SPEC.md').matchAll(/^\| (.+) \| (50[234]) \|/gm)].flatMap(([, codes = '', status]) =>
            // `_CLOSED` is short for `UND_ERR_CLOSED`.
            (codes.match(/\b[A-Z_][A-Z\d_]{3,}/g) ?? []).map((code) => [code.replace(/^_/, 'UND_ERR_'), Number(status)]));
        expect(Object.fromEntries(table)).toEqual(SystemErrorStatusMap);
    });

    it('the documents quote this version and this number of vectors', () => {
        expect(read('spec/SPEC.md')).toContain(`**Spec version: ${vectors.spec_version}**`);
        expect(read('README.md')).toContain(`(spec v${vectors.spec_version})`);
        expect(read('README.md')).toContain(`${vectors.cases.length} cases`);
    });
});
