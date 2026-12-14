import { Injectable, Logger } from '@nestjs/common';
import type { SendSmsInput, SmsPort } from '../ports/sms.port';

/**
 * Console-backed SMS adapter for local development and testing.
 * Designed as a clean hexagonal swap point for production providers (e.g., Twilio).
 */
@Injectable()
export class ConsoleSmsAdapter implements SmsPort {
  private readonly logger = new Logger(ConsoleSmsAdapter.name);

  async sendSms(input: SendSmsInput): Promise<void> {
    this.logger.log(
      JSON.stringify({
        channel: 'sms',
        provider: 'console',
        to: input.to,
        message: input.message,
        ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      }),
    );
  }
}
