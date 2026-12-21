import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MailModule } from '../mail/mail.module';
import { AccessController } from './access.controller';
import { AccessService } from './access.service';
import { AccessInvite } from './entities/access-invite.entity';
import { PlatformAdminGuard } from './platform-admin.guard';

@Module({
  imports: [TypeOrmModule.forFeature([AccessInvite]), MailModule],
  controllers: [AccessController],
  providers: [AccessService, PlatformAdminGuard],
  exports: [AccessService],
})
export class AccessModule {}
