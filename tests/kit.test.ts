import { afterEach, describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { build } from 'rolldown';
import { HttpErrorDefinitions, HttpInfoDefinitions, HttpRedirectDefinitions, HttpSuccessDefinitions } from '../src';
import { createResponseKit } from '../src/kit';
import { HttpError } from '../src/errors/HttpError';
import type { KitConfig } from '../src/types';

describe('createResponseKit (isolated instances)', () => {
    it('should apply customMessages as default messages at serialization', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            customMessages: { 404: 'Nothing to see here.', 500: 'Generic server error' },
        });
        // default message -> custom default applies
        expect(kit.error(HttpError.notFound()).error.message).toBe('Nothing to see here.');
        // explicit message wins (exposable 4xx)
        expect(kit.error(HttpError.notFound('User 42 missing')).error.message).toBe('User 42 missing');
        // 5xx sanitized -> custom default replaces the generic description
        expect(kit.error(HttpError.internalServerError('secret')).error.message).toBe('Generic server error');
    });

    it('should isolate two kits from each other', () => {
        const kitA = createResponseKit({ casing: 'camel', includeTimestamp: false });
        const kitB = createResponseKit({ casing: 'snake', includeTimestamp: false });

        expect(kitA.ok({ x: 1 }).statusCode).toBe(200);
        expect(kitA.ok({ x: 1 }).status_code).toBeUndefined();
        expect(kitB.ok({ x: 1 }).status_code).toBe(200);
    });

    it('should support configure() per instance', () => {
        const kit = createResponseKit({ includeTimestamp: false });
        kit.configure({ casing: 'camel' });
        expect(kit.getConfig().casing).toBe('camel');
        expect(kit.getConfig().includeTimestamp).toBe(false);
    });

    it('configure() merges customMessages and ignores members that are undefined', () => {
        const kit = createResponseKit({ includeTimestamp: false, isDevelopment: false, casing: 'camel', customMessages: { 404: 'a' } });
        kit.configure({ isDevelopment: undefined, casing: undefined, customMessages: { 500: 'b' } });
        expect(kit.getConfig()).toMatchObject({ isDevelopment: false, casing: 'camel', customMessages: { 404: 'a', 500: 'b' } });
        expect(createResponseKit({ casing: undefined }).getConfig()).toEqual({
            includeTimestamp: true, format: 'standard', casing: 'snake', exposeServerErrors: false, customMessages: {},
        });
        kit.configure({ customMessages: { 404: 'later' } });
        expect(kit.getConfig().customMessages).toEqual({ 404: 'later', 500: 'b' });
    });

    it('nothing handed out can change a kit, or all of them', () => {
        const kit = createResponseKit({ includeTimestamp: false, customMessages: { 404: 'a' } });
        kit.getConfig().customMessages![404] = 'changed';
        expect(kit.error(HttpError.notFound()).error.message).toBe('a');
        for (const table of [HttpErrorDefinitions, HttpSuccessDefinitions, HttpRedirectDefinitions, HttpInfoDefinitions]) {
            for (const entry of [table, ...Object.values(table)]) expect(Object.isFrozen(entry)).toBe(true);
        }
    });

    it('should apply camel casing to pagination metadata', () => {
        const kit = createResponseKit({ casing: 'camel', includeTimestamp: false });
        const res = kit.paginated([1, 2], { page: 1, limit: 2, total: 4 });
        const pagination = (res.metadata as any).pagination;
        expect(pagination.totalPages).toBe(2);
        expect(pagination.hasNext).toBe(true);
        expect(pagination.hasPrev).toBe(false);
    });

    it('should stop camel casing at the envelope: data and metadata belong to the application, at any depth', () => {
        const kit = createResponseKit({ casing: 'camel', includeTimestamp: false });
        const mine = { user_id: 1, past_orders: [{ order_id: 7 }] };
        expect(kit.success({ data: mine, metadata: { ...mine, pagination: { total_pages: 1 } } })).toEqual({
            success: true, statusCode: 200, data: mine, metadata: { ...mine, pagination: { totalPages: 1 } },
        });
        expect(kit.error(HttpError.conflict('Taken', mine)).metadata).toEqual(mine);
        expect(kit.success({ metadata: { pagination: [mine] } }).metadata).toEqual({ pagination: [mine] }); // a list of the application's
    });

    it('should have a method for each common success, with its status, data and message', () => {
        const kit = createResponseKit({ includeTimestamp: false });
        const body = (status_code: number) => ({ success: true, status_code, data: [1], message: 'Done' });
        expect(kit.ok([1], 'Done')).toEqual(body(200));
        expect(kit.created([1], 'Done')).toEqual(body(201));
        expect(kit.accepted([1], 'Done')).toEqual(body(202));
        expect(kit.partialContent([1], 'Done')).toEqual(body(206));
        expect(kit.noContent()).toEqual({ success: true, status_code: 204 });
        expect(kit.notModified()).toEqual({ success: true, status_code: 304 });
        expect(kit.paginated([1], { page: 1, limit: 1, total: 9, totalPages: 2 }, 'Done')).toMatchObject({ ...body(200), metadata: { pagination: { total_pages: 2 } } });
        expect(kit.paginatedCursor([1], {}, 'Done')).toMatchObject(body(200));
    });

    it('should support cursor pagination', () => {
        const kit = createResponseKit({ includeTimestamp: false });
        const res = kit.paginatedCursor([1, 2], { nextCursor: 'abc', limit: 2 });
        const pagination = (res.metadata as any).pagination;
        expect(pagination.next_cursor).toBe('abc');
        expect(pagination.has_next).toBe(true);
        expect(pagination.has_prev).toBe(false);
    });

    it('should echo requestId as request_id', () => {
        const kit = createResponseKit({ includeTimestamp: false });
        expect(kit.success({ requestId: 'req-1' }).request_id).toBe('req-1');
        expect(kit.error(HttpError.notFound(), { requestId: 'req-2' }).request_id).toBe('req-2');
    });

    it('should apply messageResolver (i18n hook)', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            messageResolver: (e) => (e.code === 404 ? 'Not found' : undefined),
        });
        expect(kit.error(HttpError.notFound()).error.message).toBe('Not found');
        expect(kit.error(HttpError.badRequest('Bad')).error.message).toBe('Bad');
    });

    it('should let customMessages and messageResolver speak in both formats, for a hidden 5xx too', () => {
        const texts = (config: KitConfig, err: unknown) => {
            const kit = createResponseKit({ customMessages: { 404: 'Nothing here', 500: 'Try later' }, ...config });
            return [kit.error(err).error.message, kit.problem(err).detail];
        };
        expect(texts({}, HttpError.notFound())).toEqual(['Nothing here', 'Nothing here']);
        expect(texts({}, new Error('secret'))).toEqual(['Try later', 'Try later']);
        const messageResolver: KitConfig['messageResolver'] = (e) => `errors.${e.type}`;
        expect(texts({ messageResolver }, HttpError.notFound('No user 42'))).toEqual(['errors.not_found', 'errors.not_found']);
        expect(texts({ messageResolver }, new Error('secret'))).toEqual(['errors.internal_server_error', 'errors.internal_server_error']);
    });

    it('should apply metadataSanitizer', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            metadataSanitizer: (m) => {
                const { password, ...rest } = m;
                return rest;
            },
        });
        const res = kit.error(HttpError.badRequest('x', { password: 'secret', safe: 1 }));
        expect(res.metadata).toEqual({ safe: 1 });
    });

    it('should hide metadata for non-exposed (5xx) errors', () => {
        const kit = createResponseKit({ includeTimestamp: false });
        const res = kit.error(HttpError.internalServerError('boom', { internal: 'stuff' }));
        expect(res.metadata).toBeUndefined();
        expect(res.error.message).toBe('An unexpected error occurred on the server.');
    });

    it('should expose 5xx messages when exposeServerErrors is true', () => {
        const kit = createResponseKit({ includeTimestamp: false, exposeServerErrors: true });
        const res = kit.error(HttpError.internalServerError('visible detail'));
        expect(res.error.message).toBe('visible detail');
    });

    it('should build problem details with configured typeBase', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            problemTypeBase: 'https://errors.example.com',
        });
        const problem = kit.problem(HttpError.notFound('User missing'), { instance: '/users/1' });
        expect(problem.type).toBe('https://errors.example.com/not_found');
        expect(problem.status).toBe(404);
        expect(problem.detail).toBe('User missing');
        expect(problem.instance).toBe('/users/1');
    });

    it('should give each format what it has a place for', () => {
        const responseTransformer = vi.fn((r: Record<string, unknown>) => r);
        const kit = createResponseKit({ responseTransformer });
        const err = new HttpError(429, { instance: '/orders/7', type: 'urn:problem:quota', metadata: { plan: 'free' } });
        expect(kit.problem(err)).toEqual({ type: 'urn:problem:quota', title: err.title, status: 429, detail: err.details, instance: '/orders/7' });
        expect(responseTransformer).not.toHaveBeenCalled();
        const { type, title, details } = err;
        expect(kit.error(err)).toEqual({
            success: false, status_code: 429, timestamp: expect.any(String), retry_after: 60, metadata: { plan: 'free' },
            error: { type, title, message: details, details },
        });
        expect(responseTransformer).toHaveBeenCalledOnce();
    });

    it('should include validation errors and errorCode in error responses', () => {
        const kit = createResponseKit({ includeTimestamp: false });
        const err = HttpError.validation([{ field: 'email', message: 'Invalid', code: 'invalid' }]);
        const res = kit.error(err);
        expect(res.status_code).toBe(422);
        expect(res.error.code).toBe('VALIDATION_FAILED');
        expect(res.error.errors).toEqual([{ field: 'email', message: 'Invalid', code: 'invalid' }]);
    });

    it('kit.error() is always ErrorResponse, even under a problem-format kit', () => {
        // error() is the envelope method; its return type is stable (sound) and
        // `.error` is always accessible, regardless of the kit's `format`.
        const config: KitConfig = { format: 'problem', includeTimestamp: false };
        const kit = createResponseKit(config);
        const res = kit.error(HttpError.notFound('x'));
        expect(res.success).toBe(false);
        expect(res.error.message).toBe('x');
        // ...while problem() emits RFC 9457 for the same kit.
        expect(kit.problem(HttpError.notFound('x')).status).toBe(404);
    });

    it('should include cause chain only in dev mode', () => {
        const kitProd = createResponseKit({ includeTimestamp: false, isDevelopment: false });
        const kitDev = createResponseKit({ includeTimestamp: false, isDevelopment: true });
        const err = HttpError.fromError(new Error('root cause'));

        expect(kitProd.error(err).error.causes).toBeUndefined();
        expect(kitProd.error(err).error.stack).toBeUndefined();
        expect(kitDev.error(err).error.causes).toEqual(['Error: root cause']);
        expect(kitDev.error(err).error.stack).toBeDefined();
    });
});

describe('development mode, when it is not configured', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });
    const stack = (kit = createResponseKit()) => kit.error(HttpError.internalServerError('secret')).error.stack;

    it('follows NODE_ENV at run time', () => {
        vi.stubEnv('NODE_ENV', 'development');
        expect(stack()).toContain('secret');
        vi.stubEnv('NODE_ENV', 'production');
        expect(stack()).toBeUndefined();
    });

    it.each([undefined, {}])('is off where `process` is %o', (process) => {
        vi.stubGlobal('process', process);
        expect(stack()).toBeUndefined();
    });

    it('is off where the environment may not be read, as in Deno without --allow-env', () => {
        vi.stubGlobal('process', { env: new Proxy({}, { get() { throw new Error('Requires env access'); } }) });
        expect(stack()).toBeUndefined();
        expect(createResponseKit().problem(HttpError.notFound())).toMatchObject({ status: 404 });
    });

    it('is not decided by a bundler', async () => {
        // On its default platform rolldown, like esbuild, replaces `process.env.NODE_ENV` with "development".
        const { output: [bundle] } = await build({
            input: join(__dirname, '../src/kit.ts'), write: false, output: { format: 'iife', name: 'bundled' },
        });
        const { create } = new Function(`${bundle.code}; return { create: bundled.createResponseKit };`)() as { create: typeof createResponseKit };
        expect(stack(create())).toBeUndefined();
    });
});
