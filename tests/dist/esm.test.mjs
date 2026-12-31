/**
 * ESM smoke test against the compiled artifact: core + an adapter loaded as
 * real ES modules, error detection working end to end.
 */
import test from 'node:test';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';
import { HttpError, createResponseKit } from '../../dist/index.mjs';
import { errorHandler } from '../../dist/express.mjs';

test('ESM: errorHandler recognizes a core HttpError -> 404', () => {
    const kit = createResponseKit({ includeTimestamp: false });
    let status = 0;
    let body;
    const res = {
        headersSent: false,
        setHeader() {},
        status(code) { status = code; return this; },
        json(payload) { body = payload; return this; },
    };
    errorHandler({ kit })(HttpError.notFound('nope'), { headers: {} }, res, () => {});
    assert.strictEqual(status, 404);
    assert.strictEqual(body.error.type, 'not_found');
});

test('ESM: isHttpError brand works', () => {
    assert.strictEqual(HttpError.isHttpError(HttpError.forbidden('x')), true);
});

test('ESM: a bundle of HttpError alone does not carry the adapters', async () => {
    const library = fileURLToPath(new URL('../../dist/index.mjs', import.meta.url));
    const app = {
        name: 'app',
        resolveId: (id) => (id === 'app' ? id : undefined),
        load: (id) => (id === 'app' ? `export { HttpError } from ${JSON.stringify(library)};` : undefined),
    };
    const { output } = await build({ input: 'app', plugins: [app], platform: 'node', write: false });
    assert.match(output[0].code, /class HttpError/);
    assert.doesNotMatch(output[0].code, /instancePath/); // a word of the Fastify adapter
});
