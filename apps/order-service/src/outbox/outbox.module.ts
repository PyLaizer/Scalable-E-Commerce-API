import { Module } from '@nestjs/common';
import { OutboxRelayWorker } from './outbox-relay.worker';

@Module({
  providers: [OutboxRelayWorker],
  exports: [OutboxRelayWorker],
})
export class OutboxModule {}
