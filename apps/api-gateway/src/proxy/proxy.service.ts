import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ConsulService } from '@ecommerce/common';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import type { AuthenticatedRequest } from '../auth/authenticated-request.type';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config/gateway.config';
import { CircuitBreakerService } from './circuit-breaker.service';
import { resolveRoute, USER_CONTEXT_HEADERS } from './route-registry';

const FORWARDED_REQUEST_HEADERS = [
  'content-type',
  'accept',
  'authorization',
  'stripe-signature',
  'idempotency-key',
  CORRELATION_ID_HEADER,
] as const;

const BODYLESS_METHODS = new Set(['GET', 'HEAD']);

class DownstreamServerError extends Error {
  constructor(
    public readonly serviceName: string,
    public readonly statusCode: number,
  ) {
    super(`Downstream service "${serviceName}" responded with status ${statusCode}`);
    this.name = 'DownstreamServerError';
  }
}

interface DownstreamResponse {
  status: number;
  contentType: string | null;
  body: Buffer;
}

function readHeaderValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  if (Array.isArray(value) && value.length > 0) {
    return value.join(', ');
  }
  return undefined;
}

@Injectable()
export class ProxyService {
  private readonly logger = new Logger(ProxyService.name);

  constructor(
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
    private readonly consulService: ConsulService,
    private readonly circuitBreakerService: CircuitBreakerService,
  ) {}

  async forward(req: AuthenticatedRequest, res: Response): Promise<void> {
    const match = resolveRoute(req.method, req.path);
    if (!match) {
      throw new NotFoundException(`No downstream service configured for ${req.method} ${req.path}`);
    }

    const fallbackUrl = this.config.serviceFallbackUrls[match.serviceName];
    const baseUrl = await this.consulService.resolveServiceUrl(match.serviceName, fallbackUrl);
    const targetUrl = `${baseUrl}${req.originalUrl}`;

    const headers = this.buildOutboundHeaders(req);
    const body = this.buildOutboundBody(req, headers);

    try {
      const upstream = await this.circuitBreakerService.execute<DownstreamResponse>(
        match.serviceName,
        async () => {
          const response = await fetch(targetUrl, {
            method: req.method,
            headers,
            ...(body !== undefined ? { body } : {}),
          });

          if (response.status >= 500) {
            throw new DownstreamServerError(match.serviceName, response.status);
          }

          const arrayBuffer = await response.arrayBuffer();
          return {
            status: response.status,
            contentType: response.headers.get('content-type'),
            body: Buffer.from(arrayBuffer),
          };
        },
      );

      if (upstream.contentType) {
        res.setHeader('Content-Type', upstream.contentType);
      }
      res.status(upstream.status).send(upstream.body);
    } catch (err) {
      if (err instanceof ServiceUnavailableException) {
        throw err;
      }

      if (err instanceof DownstreamServerError) {
        this.logger.error(err.message);
        throw new BadGatewayException(
          `Downstream service "${err.serviceName}" returned status ${err.statusCode}`,
        );
      }

      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Proxy error forwarding ${req.method} ${req.path} to "${match.serviceName}": ${message}`,
      );
      throw new BadGatewayException(
        `Failed to communicate with downstream service "${match.serviceName}"`,
      );
    }
  }

  private buildOutboundHeaders(req: AuthenticatedRequest): Record<string, string> {
    const headers: Record<string, string> = {};

    for (const headerName of FORWARDED_REQUEST_HEADERS) {
      const value = readHeaderValue(req.headers[headerName]);
      if (value !== undefined) {
        headers[headerName] = value;
      }
    }

    // Inject verified user identity headers only from authenticated request context.
    if (req.user) {
      headers[USER_CONTEXT_HEADERS.USER_ID] = req.user.userId;
      headers[USER_CONTEXT_HEADERS.USER_EMAIL] = req.user.email;
      headers[USER_CONTEXT_HEADERS.USER_ROLE] = req.user.role;
    }

    return headers;
  }

  private buildOutboundBody(
    req: AuthenticatedRequest,
    headers: Record<string, string>,
  ): BodyInit | undefined {
    if (BODYLESS_METHODS.has(req.method.toUpperCase())) {
      return undefined;
    }

    const rawBody: unknown = req.body;
    if (rawBody === undefined || rawBody === null) {
      return undefined;
    }

    if (Buffer.isBuffer(rawBody)) {
      return new Uint8Array(rawBody);
    }

    if (typeof rawBody === 'string') {
      return rawBody;
    }

    if (!headers['content-type']) {
      headers['content-type'] = 'application/json';
    }
    return JSON.stringify(rawBody);
  }
}
