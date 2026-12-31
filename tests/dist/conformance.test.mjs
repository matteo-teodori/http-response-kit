/**
 * The conformance vectors of the specification, replayed on the files that npm gets, in both
 * module formats. The tools of this repository do not run on Node 20: there the tests of this
 * folder are the only ones, and they have to be enough.
 */
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { statuses, cases } = require('../../spec/vectors/vectors.json');
const builds = { ESM: await import('http-response-kit'), CommonJS: require('http-response-kit') };

/** The error that a case describes: ours, or one that somebody else throws. SPEC section 11 has the format. */
function makeError({ HttpError, createErrorCatalog }, input) {
    if (input.validation) return HttpError.validation(input.validation);
    if (input.catalog) return Object.values(createErrorCatalog(input.catalog))[0]();
    if (input.status) {
        const { retryAfter, ...options } = input.options ?? {};
        return new HttpError(input.status, { ...options, retryAfter: typeof retryAfter === 'string' ? new Date(retryAfter) : retryAfter });
    }
    if (input.timeout) return new DOMException(input.errorMessage, 'TimeoutError');
    const error = Object.assign(new Error(input.errorMessage), input.systemCode && { code: input.systemCode });
    if (input.declaredStatus) Object.assign(error, { status: input.declaredStatus, expose: input.declaredStatus < 500 });
    if (input.causeMessage) {
        error.cause = Object.assign(new Error(input.causeMessage), input.causeSystemCode && { code: input.causeSystemCode });
        for (let depth = 1; depth < (input.causeDepth ?? 1); depth++) error.cause = new Error('wrapped again', { cause: error.cause });
    }
    return error;
}

const failures = {
    error: (kit, error, { requestId, additionalFields }) => kit.error(error, { requestId, additionalFields }),
    fromError: (kit, error) => kit.fromError(error),
    problem: (kit, error, { problemOptions }) => kit.problem(error, problemOptions),
};
const successes = {
    success: (kit, input) => kit.success(input),
    paginated: (kit, { data, ...page }) => kit.paginated(data, page),
    paginatedCursor: (kit, { data, ...page }) => kit.paginatedCursor(data, page),
};

for (const [format, library] of Object.entries(builds)) {
    const kitOf = (config) => library.createResponseKit({ includeTimestamp: false, isDevelopment: false, ...config });

    test(`${format}: the ${cases.length} vectors`, async (t) => {
        for (const { name, method, config, input, expected } of cases) {
            await t.test(name, () => {
                const kit = kitOf(config);
                const body = method in failures ? failures[method](kit, makeError(library, input), input) : successes[method](kit, input);
                assert.deepStrictEqual(JSON.parse(JSON.stringify(body)), expected);
            });
        }
    });

    test(`${format}: the registry of statuses, and the factory of each`, () => {
        const { HttpError, HttpErrorCode } = library;
        for (const { status, type, title, details, retry_after } of statuses) {
            const body = kitOf().error(new HttpError(status));
            assert.deepStrictEqual(body.error, { type, title, details, message: details });
            assert.strictEqual(body.retry_after, retry_after);
            const factory = HttpErrorCode[status].toLowerCase().replace(/_(.)/g, (_, letter) => letter.toUpperCase());
            const { code, message } = HttpError[factory]('Said so');
            assert.deepStrictEqual([code, message], [status, 'Said so'], factory);
        }
    });
}
