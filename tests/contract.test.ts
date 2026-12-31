/**
 * Contract conformance: validate the kit's *actual* output against its *own*
 * published JSON Schemas, for every combination of `casing` and `format`.
 *
 * This is the test class that was missing and would have caught H4 (schemas
 * only described snake_case) and H1 (adapter output diverging from the kit):
 * a camelCase kit was producing responses that violated the shipped schemas.
 */
import { describe, it, expect, vi } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import type { ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { z } from 'zod';
import { createResponseKit } from '../src/kit';
import { createApi } from '../src/api';
import { HttpError } from '../src/errors/HttpError';
import * as exported from '../src/schemas';
import { schemas, type SchemaCasing } from '../src/schemas';
import type { ResponseCasing, ResponseFormat } from '../src/types';

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);

// Compile every schema variant once.
const compiled: Record<string, ValidateFunction> = {};
for (const casing of ['snake', 'camel'] as SchemaCasing[]) {
    const set = schemas({ casing });
    compiled[`success:${casing}`] = ajv.compile(set.successResponseSchema);
    compiled[`error:${casing}`] = ajv.compile(set.errorResponseSchema);
}
const problemValidate = ajv.compile(schemas().problemDetailsSchema);

function assertValid(validate: ValidateFunction, value: unknown, label: string): void {
    const ok = validate(value);
    if (!ok) {
        throw new Error(`${label} failed schema:\n${ajv.errorsText(validate.errors, { separator: '\n' })}\n${JSON.stringify(value, null, 2)}`);
    }
    expect(ok).toBe(true);
}

const CASINGS: ResponseCasing[] = ['snake', 'camel'];
const FORMATS: ResponseFormat[] = ['standard', 'problem'];

describe('Schema shape', () => {
    it('snake variant requires status_code; camel variant requires statusCode', () => {
        expect(schemas({ casing: 'snake' }).successResponseSchema.required).toContain('status_code');
        expect(schemas({ casing: 'camel' }).successResponseSchema.required).toContain('statusCode');
        expect(schemas({ casing: 'camel' }).errorResponseSchema.required).toContain('statusCode');
    });

    it('the default named exports are the snake variant', () => {
        expect(schemas().successResponseSchema.required).toContain('status_code');
    });

    it('problem schema is casing-independent (RFC member names)', () => {
        expect(schemas({ casing: 'camel' }).problemDetailsSchema.required).toEqual(['type', 'title', 'status']);
    });

    it('openApiComponents exposes the three schemas, and responses that refer to them', () => {
        const set = schemas();
        const c = set.openApiComponents as {
            schemas: Record<string, unknown>;
            responses: Record<string, { description: string; content: Record<string, { schema: { $ref: string } }> }>;
        };
        expect(c.schemas).toEqual({ SuccessResponse: set.successResponseSchema, ErrorResponse: set.errorResponseSchema, ProblemDetails: set.problemDetailsSchema });
        const described = Object.entries(c.responses).map(([name, { description, content }]) => {
            expect(description, name).toMatch(/\w/);
            return [name, ...Object.entries(content).flatMap(([type, { schema }]) => [type, schema.$ref])];
        });
        expect(described).toEqual([
            ...['BadRequest', 'Unauthorized', 'Forbidden', 'NotFound', 'UnprocessableEntity', 'TooManyRequests', 'InternalServerError']
                .map((name) => [name, 'application/json', '#/components/schemas/ErrorResponse']),
            ['Problem', 'application/problem+json', '#/components/schemas/ProblemDetails'],
        ]);
    });

    it('every schema has a name of its own, the same at each call', () => {
        const ids = (set: ReturnType<typeof schemas>) => [set.successResponseSchema, set.errorResponseSchema, set.problemDetailsSchema].map(({ $id }) => $id);
        const at = (names: string[]) => names.map((name) => `https://github.com/matteo-teodori/http-response-kit/schemas/${name}.json`);
        expect(ids(schemas())).toEqual(at(['success-response', 'error-response', 'problem-details']));
        expect(ids(schemas({ casing: 'camel' }))).toEqual(at(['success-response.camel', 'error-response.camel', 'problem-details']));
        expect(exported).toMatchObject(schemas());
        const { successResponseSchema, errorResponseSchema, problemDetailsSchema } = exported; // code generators name the types after these
        expect([successResponseSchema, errorResponseSchema, problemDetailsSchema].map(({ title }) => title)).toEqual(['SuccessResponse', 'ErrorResponse', 'ProblemDetails']);
    });

    it('Zod reads them with z.fromJSONSchema(), as the README says', () => {
        const schema = z.fromJSONSchema(exported.errorResponseSchema as Parameters<typeof z.fromJSONSchema>[0]);
        expect(schema.safeParse(createResponseKit().error(HttpError.notFound())).success).toBe(true);
        expect(schema.safeParse(createResponseKit().ok()).success).toBe(false);
    });
});

describe('The schemas refuse what the kit never sends', () => {
    /** Every member of a body, and those inside it. `data`, and what is in `metadata`, can be anything. */
    const membersOf = (value: unknown, at: string[] = []): string[][] =>
        typeof value !== 'object' || value === null ? [] : Object.entries(value).flatMap(([key, member]) =>
            key === 'data' ? [] : [[...at, key], ...(key === 'metadata' ? [] : membersOf(member, [...at, key]))]);
    /** The body with one member changed, or removed */
    const changed = (body: object, path: string[], change: (parent: Record<string, unknown>, key: string) => void): unknown => {
        const copy = structuredClone(body) as Record<string, unknown>;
        change(path.slice(0, -1).reduce((parent, key) => parent[key] as Record<string, unknown>, copy), path.at(-1)!);
        return copy;
    };

    describe.each(CASINGS)('%s', (casing) => {
        const kit = createResponseKit({ casing });
        const err = new HttpError(429, {
            errorCode: 'QUOTA', metadata: { a: 1 }, validationErrors: [{ field: 'f', message: 'm', code: 'c' }], cause: new Error('x'), instance: '/i',
        });
        const status = casing === 'camel' ? 'statusCode' : 'status_code';
        // A body with every member there is, the members that it needs, its first and its last status.
        const bodies: Array<[string, object, string[], string, number, number]> = [
            [`success:${casing}`, kit.success({ data: 1, message: 'm', metadata: { a: 1 }, requestId: 'r' }), ['success', status], status, 100, 399],
            [`error:${casing}`, kit.error(err, { requestId: 'r', includeStack: true }),
                ['success', status, 'error', 'error.type', 'error.title', 'error.message', 'error.errors.0.field', 'error.errors.0.message'], status, 400, 599],
            ['problem', kit.problem(err, { requestId: 'r' }), ['type', 'title', 'status', 'errors.0.field', 'errors.0.message'], 'status', 100, 599],
        ];

        it.each(bodies)('%s', (name, body, required, statusName, first, last) => {
            const validate = compiled[name] ?? problemValidate;
            assertValid(validate, body, name);
            for (const path of membersOf(body)) {
                const label = path.join('.');
                // An absent member is left out, never null (SPEC section 2), and `success` tells the envelopes apart.
                expect(validate(changed(body, path, (parent, key) => { parent[key] = parent[key] === false ? true : null; })), `wrong ${label}`).toBe(false);
                if (path.at(-1) === '0') continue;
                expect(validate(changed(body, path, (parent, key) => { delete parent[key]; })), `no ${label}`).toBe(!required.includes(label));
            }
            const accepted = [first - 1, first, first + 0.5, last, last + 1].filter((value) => validate({ ...body, [statusName]: value }));
            expect(accepted).toEqual([first, last]);
        });

        it('dates and URIs that are not, but not an issue with members of its own', () => {
            expect(compiled[`error:${casing}`]!({ ...kit.error(err), timestamp: 'yesterday' })).toBe(false);
            expect(compiled[`success:${casing}`]!({ ...kit.ok(), timestamp: 'yesterday' })).toBe(false);
            for (const member of ['type', 'instance']) expect(problemValidate({ ...kit.problem(err), [member]: 'not a URI' }), member).toBe(false);
            const { errors: [issue] = [] } = kit.problem(err);
            expect(problemValidate({ ...kit.problem(err), errors: [{ ...issue, pointer: '#/f' }] })).toBe(true);
        });
    });
});

describe('A serializer that follows the schemas loses nothing', () => {
    it.each(CASINGS)('Fastify, with the schemas as response schemas [%s]', async (casing) => {
        const kit = createResponseKit({ casing });
        const set = schemas({ casing });
        const issue = { field: 'f', message: 'm', pointer: '#/f' }; // a member of ours, as in the example of RFC 9457
        const conflict = new HttpError(409, { metadata: { a: 1 }, extensions: { b: 2 }, validationErrors: [issue] });
        const bodies: Record<string, { schema: object; body: object }> = {
            '/page': { schema: set.successResponseSchema, body: kit.paginated([{ id: 1 }], { page: 1, limit: 1, total: 3 }) },
            '/error': { schema: set.errorResponseSchema, body: kit.error(conflict, { additionalFields: { docs: '/d' }, includeStack: true }) },
            '/problem': { schema: set.problemDetailsSchema, body: kit.problem(conflict, { instance: '/x', includeStack: true }) },
        };
        const app = Fastify();
        for (const [path, { schema, body }] of Object.entries(bodies)) {
            app.get(path, { schema: { response: { 200: schema } } }, async () => body);
        }
        for (const [path, { body }] of Object.entries(bodies)) {
            expect((await app.inject(path)).json(), path).toEqual(JSON.parse(JSON.stringify(body)));
        }
        await app.close();
    });
});

describe('Output conforms to the matching schema for every casing x format', () => {
    for (const casing of CASINGS) {
        for (const format of FORMATS) {
            const label = `${casing}/${format}`;
            const kit = createResponseKit({ includeTimestamp: false, casing, format });
            const successValidate = compiled[`success:${casing}`]!;
            const errorValidate = compiled[`error:${casing}`]!;

            it(`ok() [${label}]`, () => {
                assertValid(successValidate, kit.ok({ id: 1 }), `ok ${label}`);
            });
            it(`paginated() [${label}]`, () => {
                assertValid(successValidate, kit.paginated([1, 2], { page: 1, limit: 2, total: 4 }), `paginated ${label}`);
            });
            // kit.error() is always the standard envelope, regardless of format.
            it(`error() [${label}]`, () => {
                assertValid(errorValidate, kit.error(HttpError.notFound('nope')), `error ${label}`);
            });
            it(`validation error [${label}]`, () => {
                const err = HttpError.validation([{ field: 'email', message: 'bad', code: 'invalid' }]);
                assertValid(errorValidate, kit.error(err), `validation ${label}`);
            });
            // kit.problem() is always RFC 9457 Problem Details (casing-independent).
            it(`problem() [${label}]`, () => {
                assertValid(problemValidate, kit.problem(HttpError.notFound('nope')), `problem ${label}`);
            });
            it(`problem validation [${label}]`, () => {
                const err = HttpError.validation([{ field: 'email', message: 'bad', code: 'invalid' }]);
                assertValid(problemValidate, kit.problem(err), `problem validation ${label}`);
            });
        }
    }
});

function mockExpressRes() {
    const res: {
        headers: Record<string, string>;
        statusCode: number;
        body: unknown;
        headersSent: boolean;
        setHeader: (n: string, v: string) => void;
        status: (c: number) => typeof res;
        json: (b: unknown) => typeof res;
    } = {
        headers: {},
        statusCode: 0,
        body: undefined,
        headersSent: false,
        setHeader(n, v) { this.headers[n] = v; },
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
    };
    return res;
}

describe('createApi: adapter output never diverges from the kit (H1)', () => {
    for (const casing of CASINGS) {
        for (const format of FORMATS) {
            const label = `${casing}/${format}`;
            it(`success and error share casing+format [${label}]`, () => {
                const api = createApi({ includeTimestamp: false, casing, format });
                const res = mockExpressRes();
                api.express.errorHandler()(HttpError.notFound('nope'), { headers: {} }, res, vi.fn());

                // The adapter's error body must be exactly what the kit itself
                // produces: kit.problem() under problem format, kit.error() otherwise.
                const direct = format === 'problem'
                    ? api.kit.problem(HttpError.notFound('nope'))
                    : api.kit.error(HttpError.notFound('nope'));
                expect(res.body).toEqual(direct);

                // And the success envelope uses the same casing.
                const ok = api.kit.ok({ id: 1 });
                if (casing === 'camel') {
                    expect(ok).toHaveProperty('statusCode', 200);
                    expect(ok).not.toHaveProperty('status_code');
                } else {
                    expect(ok).toHaveProperty('status_code', 200);
                }

                // Problem format => problem+json content type & body.
                if (format === 'problem') {
                    expect(res.headers['Content-Type']).toBe('application/problem+json');
                    assertValid(problemValidate, res.body, `adapter problem ${label}`);
                } else {
                    assertValid(compiled[`error:${casing}`]!, res.body, `adapter error ${label}`);
                }
            });
        }
    }
});
