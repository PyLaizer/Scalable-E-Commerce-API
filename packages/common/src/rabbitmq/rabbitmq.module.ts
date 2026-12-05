import { DynamicModule, Global, Module } from '@nestjs/common';
import { RabbitMqService } from './rabbitmq.service';
import {
  RABBITMQ_MODULE_OPTIONS,
  type RabbitMqModuleOptions,
} from './rabbitmq.types';

@Global()
@Module({})
export class RabbitMqModule {
  static forRoot(options: RabbitMqModuleOptions): DynamicModule {
    return {
      module: RabbitMqModule,
      global: true,
      providers: [
        {
          provide: RABBITMQ_MODULE_OPTIONS,
          useValue: options,
        },
        RabbitMqService,
      ],
      exports: [RabbitMqService, RABBITMQ_MODULE_OPTIONS],
    };
  }
}
