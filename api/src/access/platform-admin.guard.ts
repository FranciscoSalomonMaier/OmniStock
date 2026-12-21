import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { User } from '../users/entities/user.entity';
import { AccessService } from './access.service';

/** Use after JwtAuthGuard: only people listed in PLATFORM_ADMIN_EMAILS pass. */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(private readonly access: AccessService) {}

  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest<{ user?: User }>();
    if (!user?.emailVerifiedAt || !this.access.isPlatformAdmin(user.email))
      throw new ForbiddenException(
        'Área restrita aos administradores do sistema.',
      );
    return true;
  }
}
