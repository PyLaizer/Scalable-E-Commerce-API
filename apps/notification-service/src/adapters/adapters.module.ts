import { Global, Module } from '@nestjs/common';
import { DEDUP_STORE_PORT } from '../ports/dedup-store.port';
import { EMAIL_PORT } from '../ports/email.port';
import { SMS_PORT } from '../ports/sms.port';
import { USER_CONTACT_PORT } from '../ports/user-contact.port';
import { ConsoleSmsAdapter } from './console-sms.adapter';
import { HttpUserContactAdapter } from './http-user-contact.adapter';
import { NodemailerEmailAdapter } from './nodemailer-email.adapter';
import { RedisStateAdapter } from './redis-state.adapter';

@Global()
@Module({
  providers: [
    RedisStateAdapter,
    {
      provide: EMAIL_PORT,
      useClass: NodemailerEmailAdapter,
    },
    {
      provide: SMS_PORT,
      useClass: ConsoleSmsAdapter,
    },
    {
      provide: DEDUP_STORE_PORT,
      useExisting: RedisStateAdapter,
    },
    {
      provide: USER_CONTACT_PORT,
      useClass: HttpUserContactAdapter,
    },
  ],
  exports: [
    RedisStateAdapter,
    EMAIL_PORT,
    SMS_PORT,
    DEDUP_STORE_PORT,
    USER_CONTACT_PORT,
  ],
})
export class AdaptersModule {}
