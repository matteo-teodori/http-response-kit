/**
 * Request-context integration (D2): a correlation id set once in an
 * AsyncLocalStorage store must flow into BOTH success and error responses via
 * `requestIdProvider`, without being passed explicitly to each call.
 */
import { describe, it, expect } from 'vitest';
import { createRequestContext } from '../src/context';
import { createResponseKit } from '../src/kit';
import { HttpError } from '../src/errors/HttpError';

describe('createRequestContext', () => {
    it('propagates requestId into success and error responses automatically, across an await', async () => {
        const ctx = createRequestContext();
        const kit = createResponseKit({ includeTimestamp: false, requestIdProvider: () => ctx.getRequestId() });

        const ids = await ctx.run({ requestId: 'req-42' }, async () => {
            await new Promise((resolve) => setImmediate(resolve));
            return [kit.ok({ id: 1 }), kit.error(HttpError.notFound()), kit.problem(HttpError.notFound())].map((body) => body.request_id);
        });
        expect(ids).toEqual(['req-42', 'req-42', 'req-42']);
    });

    it('an explicit requestId still wins over the provider', () => {
        const ctx = createRequestContext();
        const kit = createResponseKit({ includeTimestamp: false, requestIdProvider: () => ctx.getRequestId() });
        expect(ctx.run({ requestId: 'from-context' }, () => kit.success({ requestId: 'explicit' }).request_id)).toBe('explicit');
    });

    it('gives the whole store inside run(), and undefined outside', () => {
        const ctx = createRequestContext();
        const store = { requestId: 'r', tenant: 'acme' };
        expect(ctx.run(store, () => ctx.get())).toBe(store);
        expect(ctx.get()).toBeUndefined();
        expect(ctx.getRequestId()).toBeUndefined();
    });

    it('stores are isolated from each other', () => {
        const a = createRequestContext();
        const b = createRequestContext();
        expect(a.run({ requestId: 'a' }, () => [a.getRequestId(), b.getRequestId()])).toEqual(['a', undefined]);
    });
});
