export const EMAIL_PORT = Symbol('EMAIL_PORT');

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  correlationId?: string;
}

export interface EmailPort {
  sendEmail(input: SendEmailInput): Promise<void>;
}
