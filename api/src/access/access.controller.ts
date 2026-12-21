import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User } from '../users/entities/user.entity';
import { AccessService } from './access.service';
import { CreateInviteDto, UpdateAccessDto } from './dto/access.dto';
import { PlatformAdminGuard } from './platform-admin.guard';

@ApiTags('Access')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PlatformAdminGuard)
@Controller('admin/access')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get('users')
  users() {
    return this.access.listUsers();
  }

  @Patch('users/:id')
  setStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAccessDto,
    @CurrentUser() actor: User,
  ) {
    return this.access.setStatus(id, dto.status, actor.id);
  }

  @Get('invites')
  invites() {
    return this.access.listInvites();
  }

  @Post('invites')
  invite(@Body() dto: CreateInviteDto, @CurrentUser() actor: User) {
    return this.access.invite(dto.email, actor.id);
  }

  @Delete('invites/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.access.revokeInvite(id);
  }
}
