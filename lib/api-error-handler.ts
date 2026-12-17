import { NextResponse } from 'next/server';
import { logger } from './logger';
import { WRITE_STOP_MESSAGE, WRITE_STOP_PG_CODE } from './clinical-write-stop';

export function clinicalWriteStopResponse(correlationId?: string) {
  return NextResponse.json({
    error: WRITE_STOP_MESSAGE,
    _errorMeta: { name: 'WriteStopError', status: 423, code: 'CLINICAL_READ_ONLY', correlationId },
  }, {
    status: 423,
    headers: { 'Cache-Control': 'private, no-store', ...(correlationId ? { 'x-correlation-id': correlationId } : {}) },
  });
}

export interface ApiError {
  message: string;
  statusCode: number;
  details?: unknown;
}

/**
 * Error response envelope – `error` is always a human-readable string so
 * client code can safely do `alert(data.error)`.  Structured metadata lives
 * in the optional `_errorMeta` field for debugging / logging consumers.
 */
export interface ApiErrorResponse {
  error: string;
  _errorMeta?: {
    name: string;
    status: number;
    code?: string;
    details?: unknown;
    correlationId?: string;
  };
}

/**
 * Közös error handler API route-okhoz
 * Strukturált error envelope-t ad vissza correlationId-vel
 */
export function handleApiError(
  error: unknown,
  defaultMessage: string = 'Hiba történt',
  correlationId?: string
): NextResponse {
  if (error && typeof error === 'object' && 'code' in error && error.code === WRITE_STOP_PG_CODE) {
    return clinicalWriteStopResponse(correlationId);
  }
  logger.error('API Error:', error);

  let name = 'ApiError';
  let status = 500;
  let message = defaultMessage;
  let code: string | undefined;
  let details: unknown;

  // HTTP errors (HttpError, etc.) — duck-type status first so bundled route handlers
  // still map 401/403 when `instanceof Error` fails across duplicate modules.
  if (
    error &&
    typeof error === 'object' &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
  ) {
    const httpErr = error as {
      status: number;
      message?: string;
      name?: string;
      code?: string;
      details?: unknown;
    };
    status = httpErr.status;
    name = httpErr.name ?? 'HttpError';
    const isDevelopment = process.env.NODE_ENV === 'development';
    if (isDevelopment && httpErr.message) {
      message = httpErr.message;
    } else if (httpErr.status >= 400 && httpErr.status < 500 && httpErr.message) {
      message = httpErr.message;
    }
    if (httpErr.code) code = httpErr.code;
    if (httpErr.details !== undefined) details = httpErr.details;
  }
  // Zod validation error
  else if (error && typeof error === 'object' && 'name' in error && error.name === 'ZodError' && 'errors' in error) {
    name = 'ValidationError';
    status = 400;
    message = 'Érvénytelen adatok';
    details = (error as { errors: unknown }).errors;
  }
  // PostgreSQL error
  else if (error && typeof error === 'object' && 'code' in error) {
    const pgError = error as { code?: string; detail?: string; constraint?: string; message?: string };

    if (pgError.code === '23505') {
      name = 'ConflictError';
      status = 409;
      code = 'UNIQUE_VIOLATION';
      message = 'Már létezik ilyen rekord';
      details = pgError.detail;
    } else if (pgError.code === '23503') {
      name = 'ValidationError';
      status = 400;
      code = 'FOREIGN_KEY_VIOLATION';
      message = 'Hivatkozott rekord nem található';
      details = pgError.detail;
    } else if (pgError.code === '23502') {
      name = 'ValidationError';
      status = 400;
      code = 'NOT_NULL_VIOLATION';
      message = 'Kötelező mező hiányzik';
      details = pgError.detail;
    } else {
      logger.error('PostgreSQL error:', {
        code: pgError.code,
        detail: pgError.detail,
        constraint: pgError.constraint,
      });
    }
  }
  // Standard Error object
  else if (error instanceof Error) {
    const isDevelopment = process.env.NODE_ENV === 'development';
    message = isDevelopment ? error.message : defaultMessage;
    name = error.name || 'ApiError';

    if ('status' in error && typeof (error as any).status === 'number') {
      status = (error as any).status;
    }
    if ('code' in error && (error as any).code) {
      code = (error as any).code;
    }
    if ('details' in error && (error as any).details) {
      details = (error as any).details;
    }
  }

  const body: ApiErrorResponse = {
    error: message,
    _errorMeta: { name, status, code, details, correlationId },
  };

  const response = NextResponse.json(body, { status });
  if (correlationId) {
    response.headers.set('x-correlation-id', correlationId);
  }
  return response;
}

/**
 * Wrapper függvény API route-okhoz, ami automatikusan kezeli a hibákat
 * @deprecated Use withCorrelation from lib/api/withCorrelation instead for correlationId support
 */
export function withErrorHandler<T extends unknown[]>(
  handler: (...args: T) => Promise<NextResponse>,
  defaultErrorMessage: string = 'Hiba történt',
  correlationId?: string
) {
  return async (...args: T): Promise<NextResponse> => {
    try {
      return await handler(...args);
    } catch (error) {
      return handleApiError(error, defaultErrorMessage, correlationId);
    }
  };
}

