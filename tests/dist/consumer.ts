/**
 * An application that uses the types of the package. package.test.mjs compiles it against the
 * built declarations, with the oldest TypeScript that SUPPORT.md promises and with the newest.
 */
import {
    createApi, createErrorCatalog, createResponseKit, HttpError, HttpErrorCode, isErrorResponse, isSuccessResponse,
    type BoundAdapterOptions, type BoundApi, type CatalogEntry, type CatalogFactory, type CursorPaginationInput,
    type ErrorResponse, type ErrorResponseConfig, type HttpErrorInfo, type HttpErrorLike, type HttpErrorOptions,
    type HttpSuccessInfo, type KitConfig, type PaginationInput, type PaginationMeta, type ProblemDetails, type ProblemOptions,
    type ResponseCasing, type ResponseFormat, type ResponseKit, type SuccessResponse, type SuccessResponseConfig,
    type ValidationIssue,
} from 'http-response-kit';
import { createRequestContext, type RequestContextStore } from 'http-response-kit/context';
import { asyncHandler, errorHandler, type AdapterOptions } from 'http-response-kit/express';
import { fastifyErrorHandler } from 'http-response-kit/fastify';
import { honoErrorHandler } from 'http-response-kit/hono';
import { koaErrorHandler } from 'http-response-kit/koa';
import { schemas, type SchemaSet } from 'http-response-kit/schemas';

const context: RequestContextStore = createRequestContext();
const config: KitConfig = { format: 'problem', requestIdProvider: () => context.getRequestId() };
export const kit: ResponseKit = createResponseKit(config);
export const api: BoundApi = createApi(config);

const options: AdapterOptions = { kit, onError: (error: HttpError, id?: string) => [error.code, id] };
export const handlers = [errorHandler(options), fastifyErrorHandler(options), koaErrorHandler(options), honoErrorHandler(options)];
export const route = asyncHandler(async (req: { id: number }) => kit.ok(req.id));

const Errors = createErrorCatalog({ NO_USER: { status: HttpErrorCode.NOT_FOUND, message: 'No such user' } });
const make: CatalogFactory = Errors.NO_USER;
export const error: HttpError = make('No user 42', { retryAfter: 3 });
export const problem: ProblemDetails = kit.problem(error, { instance: '/users/42' });
export const set: SchemaSet = schemas({ casing: 'camel' });

export function read(answer: SuccessResponse<{ id: number }> | ErrorResponse): number | string | undefined {
    if (isErrorResponse(answer)) return answer.error.message;
    return isSuccessResponse(answer) ? answer.data?.id : undefined;
}

export type Others = [
    BoundAdapterOptions, CatalogEntry, CursorPaginationInput, ErrorResponseConfig, HttpErrorInfo, HttpErrorLike, HttpErrorOptions, HttpSuccessInfo,
    PaginationInput, PaginationMeta, ProblemOptions, ResponseCasing, ResponseFormat, SuccessResponseConfig, ValidationIssue,
];
export type { ExpressAsyncHandler, ExpressErrorHandler, ExpressLikeRequest, ExpressLikeResponse } from 'http-response-kit/express';
export type { AdapterOptions as FastifyOptions, FastifyLikeReply, FastifyLikeRequest } from 'http-response-kit/fastify';
export type { AdapterOptions as KoaOptions, KoaLikeContext } from 'http-response-kit/koa';
export type { AdapterOptions as HonoOptions, HonoLikeContext } from 'http-response-kit/hono';
export type { JsonSchema, SchemaCasing } from 'http-response-kit/schemas';
export type { RequestContext } from 'http-response-kit/context';

// @ts-expect-error A status is a number. Without this error the types were lost, and everything above is `any`.
new HttpError('404');
