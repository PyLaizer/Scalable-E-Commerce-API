import { DynamicModule, Global, Module } from '@nestjs/common';
import { ConsulService } from './consul.service';
import { CONSUL_MODULE_OPTIONS, type ConsulModuleOptions } from './consul.types';

@Global()
@Module({})
export class ConsulModule {
  static forRoot(options: ConsulModuleOptions): DynamicModule {
    return {
      module: ConsulModule,
      global: true,
      providers: [
        {
          provide: CONSUL_MODULE_OPTIONS,
          useValue: options,
        },
        ConsulService,
      ],
      exports: [ConsulService, CONSUL_MODULE_OPTIONS],
    };
  }
}
