import type { MercadoLivreShipment } from './mercado-livre.types';

/**
 * With `x-format-new: true`, which Omni always sends, the logistic data and
 * the sender are nested (gerenciamento-de-envios). The flat fields of the old
 * format are only a fallback.
 */
export const shipmentLogisticType = (s: MercadoLivreShipment) =>
  s.logistic?.type || s.logistic_type || null;
export const shipmentMode = (s: MercadoLivreShipment) =>
  s.logistic?.mode || null;
export const shipmentSenderId = (s: MercadoLivreShipment) => {
  const id = s.origin?.sender_id ?? s.sender_id;
  return id == null ? null : String(id);
};
/** In contingency the marketplace may still change the logistic data. */
export const isShipmentUnsettled = (s: MercadoLivreShipment) =>
  s.substatus === 'ready_to_fix';
