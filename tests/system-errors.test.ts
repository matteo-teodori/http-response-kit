import { describe, it, expect, onTestFinished } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { HttpError } from '../src/errors/HttpError';
import { mapSystemError, SystemErrorStatusMap } from '../src/errors/system-errors';
import { createResponseKit } from '../src/kit';

function sysError(code: string, message = `syscall failed: ${code}`): Error {
    const err = new Error(message) as Error & { code: string };
    err.code = code;
    return err;
}

describe('System/socket error mapping', () => {
    const kit = createResponseKit({ includeTimestamp: false });

    it('maps connection failures to 502', () => {
        for (const code of ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ENOTFOUND', 'EHOSTUNREACH']) {
            const mapped = mapSystemError(sysError(code));
            expect(mapped?.code, code).toBe(502);
            expect(mapped?.errorCode).toBe(code);
            expect(mapped?.expose).toBe(false);
        }
    });

    it('maps timeouts to 504', () => {
        for (const code of ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT']) {
            expect(mapSystemError(sysError(code))?.code, code).toBe(504);
        }
    });

    it('maps temporary conditions to 503', () => {
        for (const code of ['EAI_AGAIN', 'EMFILE', 'ENOBUFS']) {
            expect(mapSystemError(sysError(code))?.code, code).toBe(503);
        }
    });

    it('finds codes buried in the cause chain (Node fetch failed)', () => {
        // Node 18+ fetch: TypeError('fetch failed', { cause: <undici error with code> })
        const fetchFailed = new TypeError('fetch failed');
        (fetchFailed as any).cause = sysError('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.5:5432');
        const mapped = mapSystemError(fetchFailed);
        expect(mapped?.code).toBe(502);
        expect(mapped?.errorCode).toBe('ECONNREFUSED');
    });

    it.each([
        ['an expired certificate', 'CERT_HAS_EXPIRED', 502, 'CERT_HAS_EXPIRED'],
        ['a self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT', 502, 'DEPTH_ZERO_SELF_SIGNED_CERT'],
        ['https:// to a port that does not speak TLS', 'ERR_SSL_WRONG_VERSION_NUMBER', 502, 'EPROTO'],
        ['an upstream that wants a client certificate', 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED', 502, 'EPROTO'],
        ['an HTTP/2 reset', 'ERR_HTTP2_STREAM_ERROR', 502, 'ERR_HTTP2_STREAM_ERROR'],
        ['a TLS handshake that times out', 'ERR_TLS_HANDSHAKE_TIMEOUT', 504, 'ERR_TLS_HANDSHAKE_TIMEOUT'],
        ['no local port left', 'EADDRNOTAVAIL', 503, 'EADDRNOTAVAIL'],
        ['an HTTP/2 stream closed without an answer', 'UND_ERR_INFO', 502, 'UND_ERR_INFO'],
        ['a certificate that is only for clients', 'INVALID_PURPOSE', 502, 'INVALID_PURPOSE'],
        ['a certificate refused for a reason that Node has no name for', 'UNSPECIFIED', 502, 'CERT_UNTRUSTED'],
        ['a DNS query that takes too long', 'ETIMEOUT', 504, 'ETIMEOUT'],
    ])('maps %s', (_label, code, status, errorCode) => {
        const mapped = HttpError.fromError(new TypeError('fetch failed', { cause: sysError(code) }));
        expect(mapped).toMatchObject({ code: status, errorCode, expose: false });
    });

    describe('failures without a known code, from real sockets', () => {
        const listen = async (server: net.Server): Promise<string> => {
            await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
            onTestFinished(() => { server.close(); });
            return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
        };
        const failure = (request: Promise<unknown>) => request.then(() => undefined, (e: unknown) => HttpError.fromError(e));
        const get = (url: string, options: http.RequestOptions = {}) =>
            new Promise((resolve, reject) => { http.get(url, options, resolve).on('error', reject); });

        it('AbortSignal.timeout() is a gateway timeout; a plain abort is not', async () => {
            const server = http.createServer(() => {});
            const url = await listen(server);
            onTestFinished(() => { server.closeAllConnections(); });
            const timedOut = { code: 504, errorCode: 'ETIMEDOUT' };
            expect(await failure(fetch(url, { signal: AbortSignal.timeout(20) }))).toMatchObject(timedOut);
            expect(await failure(get(url, { signal: AbortSignal.timeout(20) }))).toMatchObject(timedOut);
            expect(await failure(fetch(url, { signal: AbortSignal.abort() }))).toMatchObject({ code: 500 });
        });

        it('an answer that is not HTTP is a bad gateway', async () => {
            const url = await listen(net.createServer((socket) => { socket.once('data', () => { socket.end('NOT HTTP\r\n\r\n'); }); }));
            expect(await failure(fetch(url))).toMatchObject({ code: 502, errorCode: 'EPROTO' });
            expect(await failure(get(url))).toMatchObject({ code: 502, errorCode: 'EPROTO' });
        });
    });

    it('looks inside the AggregateError of Promise.any', () => {
        expect(mapSystemError(new AggregateError([sysError('ECONNREFUSED')], 'All promises were rejected'))?.code).toBe(502);
    });

    it('a TimeoutError that is not a DOMException is ours: a busy local pool is not a gateway', () => {
        const busy = Object.assign(new Error('no connection available'), { name: 'TimeoutError' });
        expect(HttpError.fromError(busy)).toMatchObject({ code: 500, errorCode: undefined });
    });

    it('returns undefined for non-system errors', () => {
        expect(mapSystemError(new Error('plain'))).toBeUndefined();
        expect(mapSystemError('string')).toBeUndefined();
        expect(mapSystemError(null)).toBeUndefined();
        expect(mapSystemError(sysError('SOMETHING_ELSE'))).toBeUndefined();
    });

    it('fromError applies the mapping automatically', () => {
        const err = HttpError.fromError(sysError('ETIMEDOUT', 'connect ETIMEDOUT 10.0.0.9:443'));
        expect(err.code).toBe(504);
        expect(err.errorCode).toBe('ETIMEDOUT');
        expect(err.message).toBe('connect ETIMEDOUT 10.0.0.9:443'); // kept for logs
    });

    it('never leaks socket details to clients', () => {
        const response = kit.fromError(sysError('ECONNREFUSED', 'connect ECONNREFUSED db.internal:5432'));
        expect(response.status_code).toBe(502);
        expect(response.error.code).toBe('ECONNREFUSED');
        expect(JSON.stringify(response)).not.toContain('db.internal');
    });

    it('hideSystemErrorCodes keeps the syscall code on the server, in both formats', () => {
        const discreet = createResponseKit({ includeTimestamp: false, hideSystemErrorCodes: true });
        const refused = sysError('ECONNREFUSED');
        expect(kit.problem(refused).code).toBe('ECONNREFUSED'); // 2.x default
        expect(JSON.stringify([discreet.error(refused), discreet.problem(refused)])).not.toContain('ECONN');
        expect(HttpError.fromError(refused).errorCode).toBe('ECONNREFUSED'); // for the logs
        // Only that: neither the codes of the application nor an exposed error are touched.
        expect(discreet.error(new HttpError(502, { errorCode: 'BILLING_DOWN' })).error.code).toBe('BILLING_DOWN');
        expect(discreet.error(refused, { expose: true }).error.code).toBe('ECONNREFUSED');
    });

    it('HttpError instances pass through untouched even with a code property', () => {
        const original = HttpError.badRequest('nope');
        expect(HttpError.fromError(original)).toBe(original);
    });

    it('mapSystemError() leaves a deliberate HttpError alone, even one with a socket cause', () => {
        expect(mapSystemError(new HttpError(409, { cause: sysError('ECONNRESET') }))).toBeUndefined();
        expect(mapSystemError(HttpError.fromError(sysError('ECONNRESET')))).toBeUndefined();
    });

    it('map is frozen and only contains 5xx statuses', () => {
        expect(Object.isFrozen(SystemErrorStatusMap)).toBe(true);
        for (const status of Object.values(SystemErrorStatusMap)) {
            expect(status).toBeGreaterThanOrEqual(502);
            expect(status).toBeLessThanOrEqual(504);
        }
    });
});
