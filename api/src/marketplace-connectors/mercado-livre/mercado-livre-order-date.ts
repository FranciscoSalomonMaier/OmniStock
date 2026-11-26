import { MarketplaceConnectorError } from '../core/marketplace-errors';
import type { MercadoLivreOrder } from './mercado-livre.types';

export type OrderDateField =
  'date_last_updated' | 'last_updated' | 'date_created';

function validDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function resolveMercadoLivreOrderDates(
  order: MercadoLivreOrder,
  connectionId: string,
): { purchasedAt: Date; updatedAt: Date; updatedAtField: OrderDateField } {
  const purchasedAt = validDate(order.date_created);
  const context = `marketplace=MERCADO_LIVRE connectionId=${connectionId} externalOrderId=${order.id}`;
  if (!purchasedAt)
    throw new MarketplaceConnectorError(
      'INVALID_PROVIDER_RESPONSE',
      `Data externa inválida: date_created; ${context}`,
    );
  for (const field of [
    'date_last_updated',
    'last_updated',
    'date_created',
  ] as const) {
    const updatedAt = validDate(order[field]);
    if (updatedAt) return { purchasedAt, updatedAt, updatedAtField: field };
  }
  // date_created was validated above. This is defensive against future changes.
  throw new MarketplaceConnectorError(
    'INVALID_PROVIDER_RESPONSE',
    `Data externa inválida: date_last_updated,last_updated,date_created; ${context}`,
  );
}
