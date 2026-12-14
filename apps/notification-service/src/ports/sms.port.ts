export const SMS_PORT = Symbol('SMS_PORT');

export interface SendSmsInput {
  to: string;
  message: string;
  correlationId?: string;
}

export interface SmsPort {
  sendSms(input: SendSmsInput): Promise<void>;
}
