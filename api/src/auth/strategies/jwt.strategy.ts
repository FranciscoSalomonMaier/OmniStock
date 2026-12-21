import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AccessStatus } from '../../common/enums/access-status.enum';
import { UserRole } from '../../common/enums/user-role.enum';
import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/users.service';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  iat: number;
  passwordVersion?: string | null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
  }

  async validate(payload: AccessTokenPayload): Promise<User> {
    const user = await this.usersService.findById(payload.sub);
    if (!user) throw new UnauthorizedException('Sessão expirada');
    if (!user.isActive) throw new ForbiddenException('Usuário inativo');
    // 401 makes the browser drop the session of someone who lost access.
    if (user.accessStatus !== AccessStatus.APPROVED)
      throw new UnauthorizedException('Sessão expirada');
    if (
      (user.passwordChangedAt?.toISOString() ?? null) !==
      (payload.passwordVersion ?? null)
    )
      throw new UnauthorizedException('Sessão expirada');
    return user;
  }
}
