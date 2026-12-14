import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
} from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import {
  NOTIFICATION_CONFIG,
  type NotificationConfig,
} from '../config/notification.config';
import type { EmailPort, SendEmailInput } from '../ports/email.port';

@Injectable()
export class NodemailerEmailAdapter implements EmailPort, OnApplicationShutdown {
  private readonly logger = new Logger(NodemailerEmailAdapter.name);
  private readonly transporter: Transporter;

  constructor(
    @Inject(NOTIFICATION_CONFIG)
    private readonly config: NotificationConfig,
  ) {
    const auth =
      this.config.smtp.user && this.config.smtp.pass
        ? {
            user: this.config.smtp.user,
            pass: this.config.smtp.pass,
          }
        : undefined;

    this.transporter = nodemailer.createTransport({
      host: this.config.smtp.host,
      port: this.config.smtp.port,
      secure: this.config.smtp.secure,
      ...(auth ? { auth } : {}),
    });
  }

  async sendEmail(input: SendEmailInput): Promise<void> {
    await this.transporter.sendMail({
      from: this.config.smtp.from,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
      ...(input.correlationId
        ? {
            headers: {
              'X-Correlation-ID': input.correlationId,
            },
          }
        : {}),
    });

    this.logger.debug(
      `Email dispatched to ${input.to} | subject="${input.subject}"${
        input.correlationId ? ` | correlationId=${input.correlationId}` : ''
      }`,
    );
  }

  onApplicationShutdown(): void {
    this.transporter.close();
  }
}
