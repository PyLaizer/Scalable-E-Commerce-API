import { Module } from '@nestjs/common';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { RolesGuard } from '../common/roles.guard';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  controllers: [PaymentsController],
  providers: [PaymentsService, GatewayAuthGuard, RolesGuard],
  exports: [PaymentsService],
})
export class PaymentsModule {}
