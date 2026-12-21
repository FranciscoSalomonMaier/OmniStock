import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';
import { DataSource, IsNull, MoreThan } from 'typeorm';
import { AccessStatus } from '../common/enums/access-status.enum';
import { RegistrationMode } from '../common/enums/registration-mode.enum';
import { UserRole } from '../common/enums/user-role.enum';
import { CompanyMember } from '../companies/entities/company-member.entity';
import { MailService } from '../mail/mail.service';
import { User } from '../users/entities/user.entity';
import { AccessInvite } from './entities/access-invite.entity';

const INVITE_DAYS = 7;

/** Decides who may have an account: registration mode, invites and approvals. */
@Injectable()
export class AccessService implements OnModuleInit {
  private readonly logger = new Logger(AccessService.name);
  private readonly adminEmails: ReadonlySet<string>;
  readonly mode: RegistrationMode;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly mail: MailService,
  ) {
    this.mode =
      config.get<RegistrationMode>('REGISTRATION_MODE') ??
      RegistrationMode.APPROVAL;
    this.adminEmails = new Set(
      (config.get<string>('PLATFORM_ADMIN_EMAILS') ?? '')
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  onModuleInit() {
    if (this.mode !== RegistrationMode.OPEN && !this.adminEmails.size)
      this.logger.warn(
        'PLATFORM_ADMIN_EMAILS está vazio: ninguém consegue convidar ou aprovar novas contas.',
      );
  }

  isPlatformAdmin(email: string): boolean {
    return this.adminEmails.has(email.trim().toLowerCase());
  }

  /** Status of an account created without an invitation. */
  initialStatus(): AccessStatus {
    return this.mode === RegistrationMode.OPEN
      ? AccessStatus.APPROVED
      : AccessStatus.PENDING;
  }

  /**
   * Creates the account of an invited person. The token was sent to that
   * mailbox, so it also proves the e-mail address.
   */
  async registerInvited(
    token: string,
    name: string,
    email: string,
    passwordHash: string,
  ): Promise<User> {
    const normalized = email.trim().toLowerCase();
    try {
      return await this.dataSource.transaction(async (manager) => {
        const consumed = await manager.update(
          AccessInvite,
          {
            tokenHash: this.hash(token),
            email: normalized,
            acceptedAt: IsNull(),
            expiresAt: MoreThan(new Date()),
          },
          { acceptedAt: new Date() },
        );
        if (consumed.affected !== 1)
          throw new BadRequestException({
            statusCode: 400,
            code: 'INVITE_INVALID',
            message:
              'Este convite é inválido, expirou ou pertence a outro e-mail. Peça um novo convite.',
          });
        return manager.save(
          User,
          manager.create(User, {
            name: name.trim(),
            email: normalized,
            passwordHash,
            role: UserRole.VIEWER,
            emailVerifiedAt: new Date(),
            accessStatus: AccessStatus.APPROVED,
          }),
        );
      });
    } catch (error: unknown) {
      if (this.isUniqueViolation(error))
        throw new ConflictException('E-mail já cadastrado');
      throw error;
    }
  }

  /** A listed administrator never waits for approval. */
  async approvePlatformAdmin(user: User): Promise<void> {
    await this.dataSource
      .getRepository(User)
      .update(user.id, { accessStatus: AccessStatus.APPROVED });
    user.accessStatus = AccessStatus.APPROVED;
  }

  async notifyPending(user: User): Promise<void> {
    await Promise.all(
      [...this.adminEmails].map((admin) =>
        this.mail.sendAccessRequest(admin, user.name, user.email),
      ),
    );
  }

  async listUsers() {
    const [users, memberships] = await Promise.all([
      this.dataSource
        .getRepository(User)
        .find({ order: { createdAt: 'DESC' } }),
      this.dataSource
        .getRepository(CompanyMember)
        .find({ where: { isActive: true }, relations: { company: true } }),
    ]);
    const companies = new Map<string, string[]>();
    for (const { userId, company } of memberships)
      companies.set(userId, [
        ...(companies.get(userId) ?? []),
        company.tradeName,
      ]);
    return users.map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      accessStatus: user.accessStatus,
      emailVerified: Boolean(user.emailVerifiedAt),
      isPlatformAdmin: this.isPlatformAdmin(user.email),
      companies: companies.get(user.id) ?? [],
      createdAt: user.createdAt,
    }));
  }

  async setStatus(
    userId: string,
    status: AccessStatus.APPROVED | AccessStatus.BLOCKED,
    actorId: string,
  ): Promise<{ id: string; accessStatus: AccessStatus }> {
    const users = this.dataSource.getRepository(User);
    const user = await users.findOneBy({ id: userId });
    if (!user) throw new NotFoundException('Usuário não encontrado');
    if (status === AccessStatus.BLOCKED && this.isPlatformAdmin(user.email))
      throw new ConflictException(
        'Um administrador do sistema não pode ser bloqueado.',
      );
    if (user.accessStatus !== status) {
      await users.update(user.id, {
        accessStatus: status,
        ...(status === AccessStatus.BLOCKED ? { refreshTokenHash: null } : {}),
      });
      this.logger.log({
        event: `access.${status.toLowerCase()}`,
        userId,
        actorUserId: actorId,
      });
      if (status === AccessStatus.APPROVED)
        await this.mail.sendAccessApproved(user.name, user.email);
    }
    return { id: user.id, accessStatus: status };
  }

  listInvites() {
    return this.dataSource.getRepository(AccessInvite).find({
      where: { acceptedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
  }

  /** Inviting the same address again replaces the previous link. */
  async invite(email: string, actorId: string): Promise<{ message: string }> {
    const normalized = email.trim().toLowerCase();
    if (
      await this.dataSource.getRepository(User).existsBy({ email: normalized })
    )
      throw new ConflictException(
        'Já existe uma conta com esse e-mail. Libere o acesso na lista de contas.',
      );
    const token = randomBytes(32).toString('base64url');
    await this.dataSource.getRepository(AccessInvite).upsert(
      {
        email: normalized,
        tokenHash: this.hash(token),
        expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
        acceptedAt: null,
        invitedByUserId: actorId,
      },
      ['email'],
    );
    this.logger.log({ event: 'access.invited', actorUserId: actorId });
    if (!(await this.mail.sendInvite(normalized, token, INVITE_DAYS)))
      throw new ServiceUnavailableException(
        'O convite foi criado, mas o e-mail não pôde ser enviado. Convide novamente em instantes.',
      );
    return { message: `Convite enviado para ${normalized}.` };
  }

  async revokeInvite(id: string): Promise<void> {
    await this.dataSource
      .getRepository(AccessInvite)
      .delete({ id, acceptedAt: IsNull() });
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === '23505'
    );
  }
}
