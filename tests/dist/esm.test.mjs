/**
 * ESM smoke test against the compiled artifact: core + an adapter loaded as
 * real ES modules, error detection working end to end.
 */
import test from 'node:test';
import assert from 'node:assert';
import { build } from 'esbuild';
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
    const { outputFiles } = await build({
        stdin: { contents: `export { HttpError } from '../../dist/index.mjs';`, resolveDir: import.meta.dirname },
        bundle: true, format: 'esm', write: false,
    });
    assert.match(outputFiles[0].text, /class _?HttpError/);
    assert.doesNotMatch(outputFiles[0].text, /instancePath/); // a word of the Fastify adapter
});
