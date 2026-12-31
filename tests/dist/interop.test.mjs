/**
 * The ESM and the CommonJS build are two copies of the library, and an application can load both:
 * one through its own `import`, the other through a dependency that calls `require()`. Their
 * classes are not the same, so `instanceof` fails from one to the other. The brand must not.
 */
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as esm from 'http-response-kit';
import ts from 'typescript5';

const cjs = createRequire(import.meta.url)('http-response-kit');

for (const [direction, from, to] of [['an ESM error in CommonJS', esm, cjs], ['a CommonJS error in ESM', cjs, esm]]) {
    test(direction, () => {
        const error = from.HttpError.notFound('No such order');
        assert.ok(!(error instanceof to.HttpError)); // or there is only one copy, and this proves nothing
        assert.strictEqual(to.HttpError.isHttpError(error), true);
        assert.strictEqual(to.HttpError.fromError(error), error);
        assert.strictEqual(to.createResponseKit().error(error).error.message, 'No such order');
    });
}

test('within one format every entry has the same class', async () => {
    const require = createRequire(import.meta.url);
    const seen = [];
    const answer = { setHeader() {}, status() { return this; }, json() { return this; } };
    for (const { errorHandler } of [await import('http-response-kit/express'), require('http-response-kit/express')]) {
        errorHandler({ onError: (error) => { seen.push(error); } })(new Error('boom'), {}, answer, () => {});
    }
    assert.ok(seen[0] instanceof esm.HttpError);
    assert.ok(seen[1] instanceof cjs.HttpError);
});

test('the class keeps its name, which loggers print as the type of the error', () => {
    for (const { HttpError } of [esm, cjs]) assert.strictEqual(HttpError.notFound().constructor.name, 'HttpError');
});

test('it loads in an application that compiles its packages with the older meaning of class fields', () => {
    // `transpilePackages` of Next.js, for one: there a field is an assignment, and the name of a class is read-only.
    const require = createRequire(import.meta.url);
    const source = readFileSync(new URL('../../dist/shared.js', import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS } });
    assert.match(source, /^\s+statusCode;$/m);
    assert.doesNotMatch(outputText, /^\s+statusCode;$/m); // or it was not compiled, and this proves nothing
    const shared = {};
    new Function('exports', 'require', outputText)(shared, require);
    const { HttpError } = shared;
    assert.strictEqual(HttpError.notFound('No such order').constructor.name, 'HttpError');
    assert.deepStrictEqual([new HttpError(404).statusCode, new HttpError(502).statusCode], [404, undefined]);
});
