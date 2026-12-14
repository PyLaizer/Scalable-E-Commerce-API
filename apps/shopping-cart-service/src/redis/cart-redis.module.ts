import { Global, Module } from '@nestjs/common';
import { CartRedisService } from './cart-redis.service';

@Global()
@Module({
  providers: [CartRedisService],
  exports: [CartRedisService],
})
export class CartRedisModule {}
