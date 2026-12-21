import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';
import { verifyEmailTemplate } from './templates/verify-email.template';
import { resetPasswordTemplate } from './templates/reset-password.template';
import {
  accessApprovedTemplate,
  accessRequestTemplate,
  inviteTemplate,
} from './templates/access.template';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: Transporter;

  constructor(private readonly config: ConfigService) {
    const user = config.get<string>('SMTP_USER');
    const password = config.get<string>('SMTP_PASSWORD');
    this.transporter = nodemailer.createTransport({
      host: config.getOrThrow('SMTP_HOST'),
      port: config.getOrThrow('SMTP_PORT'),
      secure: config.getOrThrow('SMTP_SECURE'),
      requireTLS: config.get<boolean>('SMTP_REQUIRE_TLS') ?? false,
      auth: user && password ? { user, pass: password } : undefined,
    });
  }

  async sendEmailVerification(
    name: string,
    email: string,
    token: string,
  ): Promise<void> {
    const minutes = this.config.getOrThrow<number>(
      'EMAIL_VERIFICATION_EXPIRES_IN_MINUTES',
    );
    const url = `${this.config.getOrThrow<string>('FRONTEND_URL').replace(/\/$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
    const template = verifyEmailTemplate(name, url, minutes);
    try {
      await this.transporter.sendMail({
        from: {
          name: this.config.getOrThrow('SMTP_FROM_NAME'),
          address: this.config.getOrThrow('SMTP_FROM_EMAIL'),
        },
        to: email,
        subject: template.subject,
        text: template.text,
        html: template.html,
      });
    } catch {
      this.logger.error(
        'Falha ao enviar e-mail de confirmação pelo SMTP configurado.',
      );
      throw new Error('MAIL_DELIVERY_FAILED');
    }
  }

  async sendPasswordReset(
    name: string,
    email: string,
    token: string,
  ): Promise<void> {
    const minutes = this.config.getOrThrow<number>(
      'PASSWORD_RESET_EXPIRES_IN_MINUTES',
    );
    const url = `${this.config.getOrThrow<string>('FRONTEND_URL').replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
    const template = resetPasswordTemplate(name, url, minutes);
    try {
      await this.transporter.sendMail({
        from: {
          name: this.config.getOrThrow('SMTP_FROM_NAME'),
          address: this.config.getOrThrow('SMTP_FROM_EMAIL'),
        },
        to: email,
        ...template,
      });
    } catch {
      this.logger.error('Falha ao enviar e-mail de redefinição de senha.');
    }
  }

  sendInvite(email: string, token: string, days: number): Promise<boolean> {
    const query = new URLSearchParams({ invite: token, email }).toString();
    return this.trySend(
      email,
      inviteTemplate(this.frontendUrl(`/register?${query}`), days),
    );
  }

  sendAccessApproved(name: string, email: string): Promise<boolean> {
    return this.trySend(
      email,
      accessApprovedTemplate(name, this.frontendUrl('/login')),
    );
  }

  sendAccessRequest(
    adminEmail: string,
    name: string,
    email: string,
  ): Promise<boolean> {
    return this.trySend(
      adminEmail,
      accessRequestTemplate(name, email, this.frontendUrl('/admin/access')),
    );
  }

  private frontendUrl(path: string): string {
    return `${this.config.getOrThrow<string>('FRONTEND_URL').replace(/\/$/, '')}${path}`;
  }

  /** Never throws: tells whether the SMTP server accepted the message. */
  private async trySend(
    to: string,
    template: { subject: string; text: string; html: string },
  ): Promise<boolean> {
    try {
      await this.transporter.sendMail({
        from: {
          name: this.config.getOrThrow('SMTP_FROM_NAME'),
          address: this.config.getOrThrow('SMTP_FROM_EMAIL'),
        },
        to,
        ...template,
      });
      return true;
    } catch {
      this.logger.error('Falha ao enviar e-mail de controle de acesso.');
      return false;
    }
  }
}
