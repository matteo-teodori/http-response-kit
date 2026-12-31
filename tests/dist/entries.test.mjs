/**
 * Every entry of the `exports` map loads, in ESM and in CommonJS, and gives the names listed here:
 * they are the public API of SUPPORT.md, where a name that goes is a major and one that comes a
 * minor. attw reads the types and publint the manifest, but neither runs the files: without this,
 * an entry that throws when it is imported would be published.
 */
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { name, exports } = require('../../package.json');
const promised = {
    '.': [
        'HttpClientErrorCode', 'HttpError', 'HttpErrorCode', 'HttpErrorDefinitions', 'HttpInfoCode', 'HttpInfoDefinitions',
        'HttpRedirectCode', 'HttpRedirectDefinitions', 'HttpServerErrorCode', 'HttpSuccessCode', 'HttpSuccessDefinitions',
        'PROBLEM_CONTENT_TYPE', 'ResponseKit', 'SystemErrorStatusMap', 'createApi', 'createErrorCatalog', 'createResponseKit',
        'getErrorDefinition', 'getSuccessDefinition', 'isErrorResponse', 'isProblemDetails', 'isSuccessResponse',
        'mapSystemError', 'toProblem',
    ],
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
        assert.deepStrictEqual(Object.keys(await import(specifier)).sort(), promised[entry]);
        assert.deepStrictEqual(Object.keys(require(specifier)).sort(), promised[entry]);
    });
}
