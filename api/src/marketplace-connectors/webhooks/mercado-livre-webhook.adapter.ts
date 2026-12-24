/* eslint-disable @typescript-eslint/require-await -- async adapter contract; this provider performs local validation only */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MarketplaceWebhookAdapter,
  MarketplaceWebhookRequest,
  MarketplaceWebhookEventType as Type,
  NormalizedMarketplaceWebhook,
} from './webhook.contracts';
import {
  WebhookRejectedException,
  WebhookRejectionReason,
} from './webhook-rejected.exception';
import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';
const KNOWN_FIELDS = new Set([
  '_id',
  'resource',
  'topic',
  'user_id',
  'application_id',
  'attempts',
  'sent',
  'received',
]);
const TOPIC_PATTERN = /^[a-zA-Z0-9_.-]{1,80}$/;
const MAX_LOGGED_FIELDS = 20;

function toId(value: unknown): string | null {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && /^\d{1,30}$/.test(value) ? value : null;
}
/** Field names only, never their values, so they can be logged. */
function safeFieldNames(names: string[]): string[] {
  return names
    .slice(0, MAX_LOGGED_FIELDS)
    .map((name) => (/^[a-zA-Z0-9_.-]{1,40}$/.test(name) ? name : '(inválido)'));
}
function isIsoDate(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
type ParsedNotification = Record<string, unknown> & {
  application_id: string;
  user_id: string;
  topic: string;
  resource: string;
};
@Injectable()
export class MercadoLivreWebhookAdapter implements MarketplaceWebhookAdapter {
  constructor(private config: ConfigService) {}
  async validateRequest(request: MarketplaceWebhookRequest) {
    this.parse(request.payload);
    return {
      valid: true,
      mechanism: 'APPLICATION_AND_AUTHENTICATED_RESOURCE' as const,
    };
  }
  /**
   * Mercado Livre adds fields to its notifications (e.g. `actions`), so unknown
   * ones are dropped instead of rejecting the notification: a 400 makes it
   * retry and eventually disable the topic. They are never stored or used.
   */
  private parse(value: unknown): ParsedNotification {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new WebhookRejectedException('INVALID_BODY');
    const p = value as Record<string, unknown>;
    const applicationId = toId(p.application_id);
    const reject = (reason: WebhookRejectionReason) =>
      new WebhookRejectedException(reason, {
        ...(typeof p.topic === 'string' && TOPIC_PATTERN.test(p.topic)
          ? { topic: p.topic }
          : {}),
        ...(applicationId ? { applicationId } : {}),
        fields: safeFieldNames(Object.keys(p)),
      });
    if (!applicationId) throw reject('INVALID_APPLICATION_ID');
    if (applicationId !== this.config.get<string>('MERCADO_LIVRE_CLIENT_ID'))
      throw reject('APPLICATION_MISMATCH');
    const userId = toId(p.user_id);
    if (!userId) throw reject('INVALID_USER_ID');
    if (typeof p.topic !== 'string' || !TOPIC_PATTERN.test(p.topic))
      throw reject('INVALID_TOPIC');
    if (
      typeof p.resource !== 'string' ||
      !/^\/[a-zA-Z0-9_/-]{1,499}$/.test(p.resource)
    )
      throw reject('INVALID_RESOURCE');
    if (
      p._id !== undefined &&
      (typeof p._id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(p._id))
    )
      throw reject('INVALID_EVENT_ID');
    if (
      [p.sent, p.received].some(
        (date) => date !== undefined && !isIsoDate(date),
      )
    )
      throw reject('INVALID_DATE');
    if (
      p.attempts !== undefined &&
      (!Number.isSafeInteger(p.attempts) || Number(p.attempts) < 0)
    )
      throw reject('INVALID_ATTEMPTS');
    return {
      ...Object.fromEntries(
        Object.entries(p).filter(([field]) => KNOWN_FIELDS.has(field)),
      ),
      application_id: applicationId,
      user_id: userId,
      topic: p.topic,
      resource: p.resource,
    };
  }
  async normalize(
    request: MarketplaceWebhookRequest,
  ): Promise<NormalizedMarketplaceWebhook> {
    const p = this.parse(request.payload),
      { topic, resource } = p;
    let type = Type.UNKNOWN,
      order: string | null = null,
      product: string | null = null,
      shipment: string | null = null,
      resourceId: string | null = null;
    const routes: Record<string, { pattern: RegExp; type: Type }> = {
      orders_v2: { pattern: /^\/orders\/(\d+)$/, type: Type.ORDER_UPDATED },
      orders: { pattern: /^\/orders\/(\d+)$/, type: Type.ORDER_UPDATED },
      created_orders: {
        pattern: /^\/orders\/(\d+)$/,
        type: Type.ORDER_CREATED,
      },
      payments: {
        pattern: /^\/collections\/(\d+)$/,
        type: Type.PAYMENT_APPROVED,
      },
      shipments: {
        pattern: /^\/shipments\/(\d+)$/,
        type: Type.SHIPMENT_UPDATED,
      },
      'stock-location': {
        pattern: /^\/user-products\/(ML[A-Z]U\d+)\/stock$/,
        type: Type.STOCK_UPDATED,
      },
      items: { pattern: /^\/items\/(ML[A-Z]\d+)$/, type: Type.PRODUCT_UPDATED },
    };
    const route = routes[topic];
    if (route) {
      const match = route.pattern.exec(resource);
      // Any other path stays UNKNOWN: it is recorded as ignored, never fetched.
      if (match) {
        resourceId = match[1];
        type = route.type;
        if (['orders', 'orders_v2', 'created_orders'].includes(topic))
          order = resourceId;
        if (topic === 'items') product = resourceId;
        if (topic === 'shipments') shipment = resourceId;
      }
    }
    const payload: Record<string, unknown> = {
      resource,
      topic,
      user_id: p.user_id,
      application_id: p.application_id,
    };
    for (const k of ['_id', 'attempts', 'sent', 'received'])
      if (p[k] !== undefined) payload[k] = p[k];
    return {
      marketplace: SalesChannelCode.MERCADO_LIVRE,
      eventType: type,
      externalEventId: typeof p._id === 'string' ? p._id : null,
      externalAccountId: p.user_id,
      externalResourceId: resourceId,
      externalOrderId: order,
      externalProductId: product,
      externalShipmentId: shipment,
      resource,
      topic,
      occurredAt: p.received
        ? new Date(p.received as string)
        : p.sent
          ? new Date(p.sent as string)
          : null,
      receivedAt: new Date(),
      payload,
    };
  }
}
