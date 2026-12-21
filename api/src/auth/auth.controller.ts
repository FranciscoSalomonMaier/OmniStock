import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { User } from '../users/entities/user.entity';
import { AccessService } from '../access/access.service';
import { AuthResult, AuthService } from './auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendVerificationDto } from './dto/resend-verification.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password-reset.dto';

const REFRESH_COOKIE = 'omnistock_refresh_token';
type CookieRequest = { cookies?: Record<string, unknown> };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly access: AccessService,
  ) {}

  @Get('registration')
  @ApiOperation({ summary: 'Informar como novas contas são criadas' })
  registration() {
    return { mode: this.access.mode };
  }

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 900000 } })
  @ApiOperation({ summary: 'Cadastrar usuário e enviar confirmação' })
  @ApiCreatedResponse({ description: 'Cadastro pendente de confirmação' })
  @ApiConflictResponse({ description: 'E-mail já cadastrado' })
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Post('verify-email')
  @Throttle({ default: { limit: 10, ttl: 900000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirmar endereço de e-mail' })
  @ApiOkResponse({ description: 'E-mail confirmado' })
  @ApiUnauthorizedResponse({ description: 'Link inválido ou expirado' })
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 900000 } })
  @ApiOperation({ summary: 'Reenviar confirmação de e-mail' })
  @ApiOkResponse({
    description: 'Resposta genérica para evitar enumeração de contas',
  })
  resendVerification(@Body() dto: ResendVerificationDto) {
    return this.auth.resendVerification(dto.email);
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 900000 } })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 900000 } })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.password);
  }

  @Post('login')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Entrar' })
  @ApiOkResponse({ description: 'Login realizado' })
  @ApiUnauthorizedResponse({ description: 'Credenciais inválidas' })
  @ApiForbiddenResponse({
    description:
      'Usuário inativo, EMAIL_NOT_VERIFIED, ACCOUNT_PENDING_APPROVAL ou ACCOUNT_BLOCKED',
  })
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.respondWithSession(await this.auth.login(dto), response);
  }

  @Post('refresh')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: CookieRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.respondWithSession(
      await this.auth.refresh(this.readRefreshCookie(request)),
      response,
    );
  }

  @Post('logout')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() request: CookieRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.logout(this.readRefreshCookie(request));
    response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  me(@CurrentUser() user: User) {
    return this.auth.toSessionUser(user);
  }

  private respondWithSession(result: AuthResult, response: Response) {
    response.cookie(REFRESH_COOKIE, result.refreshToken, this.cookieOptions());
    return { user: result.user, accessToken: result.accessToken };
  }
  private cookieOptions() {
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: this.config.get('NODE_ENV') === 'production',
      path: '/api/auth',
      maxAge: this.config.getOrThrow<number>('JWT_REFRESH_MAX_AGE_MS'),
    };
  }
  private readRefreshCookie(request: CookieRequest): string | undefined {
    const value = request.cookies?.[REFRESH_COOKIE];
    return typeof value === 'string' ? value : undefined;
  }
}
