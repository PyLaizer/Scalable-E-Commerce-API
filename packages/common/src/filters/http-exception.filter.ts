import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiErrorResponse } from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';

interface NestHttpErrorPayload {
  message?: string | string[];
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseHttpErrorPayload(value: unknown): NestHttpErrorPayload {
  if (!isRecord(value)) {
    return {};
  }

  const result: NestHttpErrorPayload = {};

  if (typeof value['error'] === 'string') {
    result.error = value['error'];
  }

  const rawMessage = value['message'];
  if (typeof rawMessage === 'string') {
    result.message = rawMessage;
  } else if (
    Array.isArray(rawMessage) &&
    rawMessage.every((item): item is string => typeof item === 'string')
  ) {
    result.message = rawMessage;
  }

  return result;
}

function readCorrelationId(req: Request): string | undefined {
  const headerValue = req.headers[CORRELATION_ID_HEADER];
  if (typeof headerValue === 'string' && headerValue.trim().length > 0) {
    return headerValue.trim();
  }
  if (Array.isArray(headerValue)) {
    const first = headerValue[0]?.trim();
    if (first) {
      return first;
    }
  }
  return undefined;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const correlationId = readCorrelationId(request);
    const path = request.originalUrl || request.url;

    let statusCode: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = 'Internal Server Error';
    let message: string | string[] = 'An unexpected error occurred';

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        error = HttpStatus[statusCode] ?? 'Http Exception';
        message = exceptionResponse;
      } else {
        const parsed = parseHttpErrorPayload(exceptionResponse);
        error = parsed.error ?? HttpStatus[statusCode] ?? 'Http Exception';
        message = parsed.message ?? exception.message;
      }
    } else if (exception instanceof Error) {
      this.logger.error(
        `Unhandled exception on ${request.method} ${path} [correlationId=${correlationId ?? 'none'}]: ${exception.message}`,
        exception.stack,
      );
    } else {
      this.logger.error(
        `Unhandled non-Error exception on ${request.method} ${path} [correlationId=${correlationId ?? 'none'}]`,
      );
    }

    const body: ApiErrorResponse = {
      statusCode,
      error,
      message,
      path,
      timestamp: new Date().toISOString(),
      ...(correlationId ? { correlationId } : {}),
    };

    response.status(statusCode).json(body);
  }
}
