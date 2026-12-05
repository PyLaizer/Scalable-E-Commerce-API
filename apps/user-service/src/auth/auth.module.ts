import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import {
  USER_SERVICE_CONFIG,
  type UserServiceConfig,
} from '../config/user-service.config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [USER_SERVICE_CONFIG],
      useFactory: (config: UserServiceConfig) => ({
        secret: config.jwtAccessSecret,
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
