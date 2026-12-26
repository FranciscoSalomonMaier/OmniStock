import { shipmentLogisticType } from '../../marketplace-connectors/mercado-livre/mercado-livre-shipment';
import type { MercadoLivreShipment } from '../../marketplace-connectors/mercado-livre/mercado-livre.types';
import type { ShipmentRelease } from './fiscal-provider.contracts';

/** Logistics that stop at `invoice_pending` (importar-nota-fiscal). */
const INVOICE_STEP: readonly (string | null)[] = [
  'drop_off',
  'xd_drop_off',
  'cross_docking',
  'xd_same_day',
];

/**
 * A sale scheduled for later is `buffered` until `lead_time.buffering.date`
 * (mercado-envios-2); then `invoice_pending` asks for the invoice
 * (importar-nota-fiscal). Only `invoice_pending` counts as released.
 */
export function mercadoLivreShipmentRelease(
  s: MercadoLivreShipment,
): ShipmentRelease {
  const releaseDate = s.lead_time?.buffering?.date || null;
  const is = (state: ShipmentRelease['state']) => ({ state, releaseDate });
  if (s.status === 'cancelled') return is('CANCELED');
  if (['shipped', 'delivered', 'not_delivered'].includes(s.status))
    return is('PASSED');
  if (s.substatus === 'invoice_pending') return is('RELEASED');
  if (['pending', 'handling'].includes(s.status)) return is('WAITING');
  if (s.status === 'ready_to_ship' && s.substatus === 'buffered')
    return is('WAITING');
  return is(
    s.status === 'ready_to_ship' &&
      s.substatus &&
      INVOICE_STEP.includes(shipmentLogisticType(s))
      ? 'PASSED'
      : 'UNKNOWN',
  );
}
