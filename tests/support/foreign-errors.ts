/**
 * Errors that are not ours, and what our client must get for each of them.
 *
 * Whatever an upstream or the server wrote for itself contains the word "secret": it must
 * never reach the client. Everything runs through HttpError.fromError() on its own, and
 * through every adapter over the wire.
 */
import { createRequire } from 'node:module';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import createError from 'http-errors';
import { HttpError } from '../../src/errors/HttpError';

const superagent = createRequire(import.meta.url)('superagent');

export interface ForeignCase {
    what: string;
    make: () => unknown;
    status: number;
    /** The text the client must see. Absent: the generic description of the status. */
    text?: string;
}

/** What the SDK of an upstream throws: the status and the headers of ITS answer. */
class SdkError extends Error {
    status = 401;
    statusCode = 401;
    headers = { 'set-cookie': 'upstream=secret', 'www-authenticate': 'Bearer realm="secret"', 'retry-after': '3' };
}
const stripeLike = () => Object.assign(new Error('secret: invalid API key'), { statusCode: 401, type: 'StripeAuthenticationError' });

/** The error superagent throws for an answer of a real upstream. */
async function askUpstream(status: number, body: string): Promise<unknown> {
    const server = http.createServer((_req, res) => { res.writeHead(status, { 'content-type': 'application/json' }).end(body); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        await superagent.get(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
        throw new Error('the upstream should have refused');
    } catch (err) {
        return err;
    } finally {
        server.close();
    }
}

/** A class that has the status, as the errors of restify-clients do. */
class UnauthorizedError extends Error {}
Object.assign(UnauthorizedError.prototype, { statusCode: 401 });

/** What another copy of http-errors makes: there the class says everything. */
class OtherNotFound extends Error {}
Object.assign(OtherNotFound.prototype, { status: 404, statusCode: 404, expose: true });

class CouponError extends Error {}
class AppError extends Error {
    status = 402;
    expose = true;
}

/** What `fs` throws. http-errors declares its text public on a 404. */
const missingFile = () => {
    const path = '/srv/secret/a.png';
    return Object.assign(new Error(`ENOENT: no such file or directory, stat '${path}'`), { errno: -2, code: 'ENOENT', syscall: 'stat', path });
};

/** What a client of a database, or `fetch`, throws when the other side does not listen. */
const refusedConnection = () => Object.assign(new Error('connect ECONNREFUSED secret:5432'), { code: 'ECONNREFUSED', syscall: 'connect' });

/** Errors whose status was chosen for our client. */
export const believed: ForeignCase[] = [
    { what: 'http-errors 404', make: () => createError(404, 'No such order'), status: 404, text: 'No such order' },
    { what: 'http-errors 503', make: () => createError(503, 'secret pool exhausted'), status: 503 },
    { what: 'a 404 that hides its text, as `send` makes them', make: () => createError(404, new Error('ENOENT /srv/secret/a.png'), { expose: false }), status: 404 },
    { what: 'a missing file, as koa-send makes a 404 of it', make: () => createError(404, missingFile()), status: 404 },
    { what: 'a refused connection, on which http-errors writes a 500: nobody chose that', make: () => createError(refusedConnection()), status: 502 },
    { what: 'a refused connection that somebody made a 503', make: () => createError(503, refusedConnection()), status: 503 },
    { what: 'a 500 that is public on purpose, about a refused connection', make: () => createError(500, 'We cannot reach your bank', { expose: true, cause: refusedConnection() }), status: 500, text: 'We cannot reach your bank' },
    { what: 'raw-body: our client hung up', make: () => createError(400, 'request aborted', { code: 'ECONNABORTED' }), status: 400, text: 'request aborted' },
    { what: 'http-errors around an application error', make: () => createError(409, new CouponError('Coupon expired')), status: 409, text: 'Coupon expired' },
    { what: 'http-errors around an error of another copy of http-errors', make: () => createError(new OtherNotFound('No such order')), status: 404, text: 'No such order' },
    { what: 'an application class with status and expose', make: () => new AppError('Upgrade your plan'), status: 402, text: 'Upgrade your plan' },
];

/** Errors whose status is somebody else's answer, in every disguise found so far. */
export const refused: ForeignCase[] = [
    { what: 'an SDK error', make: () => new SdkError('secret: key rejected'), status: 500 },
    { what: 'an SDK error with only `statusCode`', make: stripeLike, status: 500 },
    { what: 'createError(502, sdkError)', make: () => createError(502, new SdkError('secret: key rejected')), status: 500 },
    { what: 'createError(502, sdkError) with only `statusCode`', make: () => createError(502, stripeLike()), status: 500 },
    { what: 'createError(502, sdkError) with the status in its class', make: () => createError(502, new UnauthorizedError('secret: key rejected')), status: 500 },
    { what: 'a superagent error', make: () => askUpstream(401, '{"error":"secret"}'), status: 500 },
    { what: 'createError(502, superagentError), a plain Error', make: async () => createError(502, await askUpstream(401, '{}') as Error), status: 500 },
    { what: 'superagent on an unreadable 400: a SyntaxError with a piece of the body', make: () => askUpstream(400, 'secret-db-7 is down'), status: 500 },
    { what: 'an `expose` that is not a boolean', make: () => Object.assign(new Error('secret'), { status: 404, expose: 'public' }), status: 500 },
    // A 400 is what frameworks give to a body or a URL that does not parse: each has its own marks, and these are not enough.
    { what: 'an SDK error for a 400', make: () => Object.assign(new Error('secret'), { statusCode: 400 }), status: 500 },
    { what: 'an SDK error for a 400, with the body of the answer', make: () => Object.assign(new Error('secret'), { status: 400, body: '{"error":"secret"}' }), status: 500 },
    { what: 'a SyntaxError with the 401 of an upstream', make: () => Object.assign(new SyntaxError('secret'), { statusCode: 401 }), status: 500 },
    { what: 'a SyntaxError with the 401 of an upstream and its body', make: () => Object.assign(new SyntaxError('secret'), { status: 401, body: 'secret' }), status: 500 },
    { what: 'a URIError with the 401 of an upstream', make: () => Object.assign(new URIError('secret'), { status: 401 }), status: 500 },
    { what: 'our own fetch wrapper', make: () => Object.assign(new Error('secret'), { status: 401, statusCode: 401 }), status: 500 },
    { what: 'the members of an HttpError on another Error: it has none of its methods', make: () => Object.assign(new Error('secret'), HttpError.conflict('secret')), status: 500 },
    { what: 'the JSON error of another Fastify service, copied', make: () => Object.assign(new Error('secret'), { statusCode: 401, code: 'FST_JWT_NO_AUTHORIZATION_IN_HEADER' }), status: 500 },
];

/** What `throw await res.json()` gives: another service can write there every proof that we look for. */
export const refusedJson: ForeignCase[] = [
    { ...HttpError.conflict('secret') }, // not JSON, but a plain object as well: `throw { ...err }`
    { expose: true, status: 401, statusCode: 401 },
    { name: 'SyntaxError', status: 400, body: '{"a":' },
    { name: 'FastifyError', code: 'FST_ERR_VALIDATION', statusCode: 400 },
].map((json) => ({ what: `the JSON ${JSON.stringify(json)}`, make: () => ({ ...json, message: 'secret' }), status: 500 }));
