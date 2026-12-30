/**
 * Every entry of the `exports` map loads, in ESM and in CommonJS, and gives the same names in
 * both. attw reads the types and publint the manifest, but neither runs the files: without
 * this, an entry that throws when it is imported would be published.
 */
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { name, exports } = require('../../package.json');
const promised = {
    '.': ['HttpError', 'createApi', 'createErrorCatalog', 'createResponseKit', 'toProblem'],
    './express': ['asyncHandler', 'errorHandler', 'notFoundHandler'],
    './fastify': ['fastifyErrorHandler', 'fastifyNotFoundHandler'],
    './koa': ['koaErrorHandler', 'koaNotFoundHandler'],
    './hono': ['honoErrorHandler', 'honoNotFoundHandler'],
    './schemas': ['errorResponseSchema', 'openApiComponents', 'problemDetailsSchema', 'schemas', 'successResponseSchema'],
    './context': ['createRequestContext'],
};
const entries = Object.keys(exports).filter((entry) => entry !== './package.json');

test('the list above has every entry', () => {
    assert.deepStrictEqual(Object.keys(promised).sort(), [...entries].sort());
});

for (const entry of entries) {
    test(`${entry} loads in ESM and CommonJS`, async () => {
        const specifier = name + entry.slice(1); // a package can import itself by name
        const esm = Object.keys(await import(specifier)).sort();
        const cjs = Object.keys(require(specifier)).sort();
        for (const member of promised[entry]) assert.ok(esm.includes(member), `${specifier} does not export ${member}`);
        assert.deepStrictEqual(cjs, esm);
    });
}
