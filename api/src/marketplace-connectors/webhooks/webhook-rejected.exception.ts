import { BadRequestException } from '@nestjs/common';

export type WebhookRejectionReason =
  | 'INVALID_BODY'
  | 'INVALID_APPLICATION_ID'
  | 'APPLICATION_MISMATCH'
  | 'INVALID_USER_ID'
  | 'INVALID_TOPIC'
  | 'INVALID_RESOURCE'
  | 'INVALID_EVENT_ID'
  | 'INVALID_DATE'
  | 'INVALID_ATTEMPTS';

/** Safe-to-log context: only values that already passed a strict format check. */
export interface WebhookRejectionDetails {
  topic?: string;
  applicationId?: string;
  fields?: string[];
}

/** The sender only sees the generic message; reason and details go to the log. */
export class WebhookRejectedException extends BadRequestException {
  constructor(
    readonly reason: WebhookRejectionReason,
    readonly details: WebhookRejectionDetails = {},
  ) {
    super('Notificação inválida.');
  }
}
