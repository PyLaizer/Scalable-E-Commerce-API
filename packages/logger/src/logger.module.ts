import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { CORRELATION_ID_HEADER } from './correlation.constants';

export interface AppLoggerOptions {
  serviceName: string;
  level?: string;
  pretty?: boolean;
}

@Module({})
export class AppLoggerModule {
  static forRoot(options: AppLoggerOptions): DynamicModule {
    const level = options.level ?? 'info';

    return {
      module: AppLoggerModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level,
            base: {
              service: options.serviceName,
            },
            genReqId: (req: IncomingMessage): string => {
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
              return randomUUID();
            },
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'password',
                'refreshToken',
                '*.password',
                '*.refreshToken',
              ],
              censor: '[REDACTED]',
            },
            ...(options.pretty
              ? {
                  transport: {
                    target: 'pino-pretty',
                    options: {
                      colorize: true,
                      singleLine: true,
                      translateTime: 'SYS:standard',
                    },
                  },
                }
              : {}),
          },
        }),
      ],
      exports: [LoggerModule],
    };
  }
}
