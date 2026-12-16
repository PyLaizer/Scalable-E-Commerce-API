import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedUser } from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import { CurrentUser } from '../common/current-user.decorator';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { AuthService } from './auth.service';
import type {
  AuthResponse,
  ResendVerificationResponse,
  TokenPair,
  VerifyEmailResponse,
} from './auth.types';
import { LoginDto } from './dto/login.dto';
import { LogoutDto } from './dto/logout.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';

@ApiTags('Auth')
@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Register a new customer account' })
  @ApiResponse({ status: 201, description: 'User registered and tokens issued' })
  @ApiResponse({ status: 409, description: 'Email is already registered' })
  register(
    @Body() dto: RegisterDto,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<AuthResponse> {
    return this.authService.register(dto, correlationId);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Authenticate with email and password' })
  @ApiResponse({ status: 200, description: 'Authenticated and tokens issued' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  login(@Body() dto: LoginDto): Promise<AuthResponse> {
    return this.authService.login(dto);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate refresh token and issue a new token pair' })
  @ApiResponse({ status: 200, description: 'Token pair rotated' })
  @ApiResponse({ status: 401, description: 'Invalid, expired, or reused refresh token' })
  refresh(@Body() dto: RefreshTokenDto): Promise<TokenPair> {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @UseGuards(GatewayAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a specific refresh token' })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  logout(@Body() dto: LogoutDto): Promise<{ message: string }> {
    return this.authService.logout(dto);
  }

  @Post('logout-all')
  @UseGuards(GatewayAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke all active refresh tokens for the current user' })
  @ApiResponse({ status: 200, description: 'All sessions revoked successfully' })
  logoutAll(@CurrentUser() user: AuthenticatedUser): Promise<{ message: string }> {
    return this.authService.logoutAll(user.userId);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify a user email address using a single-use token' })
  @ApiResponse({ status: 200, description: 'Email verified successfully' })
  @ApiResponse({ status: 400, description: 'Invalid or expired verification token' })
  verifyEmail(@Body() dto: VerifyEmailDto): Promise<VerifyEmailResponse> {
    return this.authService.verifyEmail(dto);
  }

  @Post('resend-verification')
  @UseGuards(GatewayAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Send or resend an email verification link for the current user' })
  @ApiResponse({ status: 200, description: 'Verification email sent' })
  @ApiResponse({ status: 400, description: 'Email is already verified' })
  @ApiResponse({ status: 429, description: 'Cooldown active before next verification email' })
  resendVerification(
    @CurrentUser() user: AuthenticatedUser,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<ResendVerificationResponse> {
    return this.authService.resendVerification(user.userId, correlationId);
  }
}
