import { EntityManager } from 'typeorm';
import { FiscalStatus, OrderHistorySource } from '../orders/enums/order.enums';
import {
  Order,
  OrderFiscalData,
  OrderStatusHistory,
} from '../orders/entities/order.entity';
import {
  FiscalDocument,
  FiscalDocumentEvent,
} from './entities/fiscal-document.entity';

/** Same per-order lock used by the invoice query. */
export const lockFiscalOrder = (
  m: EntityManager,
  companyId: string,
  orderId: string,
) =>
  m.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
    `fiscal-order:${companyId}`,
    orderId,
  ]);

/**
 * A SEFAZ homologation invoice has no fiscal value. When an order was
 * projected from one (the environment was learnt later, e.g. from the XML),
 * the projection is withdrawn explicitly and recorded: this is a correction
 * of wrong data, not a status regression.
 */
export async function withdrawHomologationProjection(
  m: EntityManager,
  doc: FiscalDocument,
  context: { source: string; userId: string | null; correlationId: string },
) {
  const linked = await m.getRepository(OrderFiscalData).find({
    select: { orderId: true },
    where: { companyId: doc.companyId, invoiceId: doc.id },
  });
  let withdrawn = 0;
  for (const { orderId } of linked) {
    await lockFiscalOrder(m, doc.companyId, orderId);
    const row = await m
      .getRepository(OrderFiscalData)
      .createQueryBuilder('f')
      .setLock('pessimistic_write')
      .where('f.companyId=:companyId AND f.orderId=:orderId', {
        companyId: doc.companyId,
        orderId,
      })
      .getOne();
    if (!row || row.invoiceId !== doc.id) continue;
    const order = await m
      .getRepository(Order)
      .createQueryBuilder('o')
      .setLock('pessimistic_write')
      .where('o.companyId=:companyId AND o.id=:orderId', {
        companyId: doc.companyId,
        orderId,
      })
      .getOneOrFail();
    const next = FiscalStatus.WAITING_MARKETPLACE;
    await m.getRepository(OrderFiscalData).update(
      { id: row.id },
      {
        fiscalStatus: next,
        invoiceId: null,
        invoiceAccessKey: null,
        invoiceNumber: null,
        invoiceSeries: null,
        issuedAt: null,
      },
    );
    await m
      .getRepository(Order)
      .update(
        { id: order.id, companyId: order.companyId },
        { fiscalStatus: next, invoicedAt: null },
      );
    await m.getRepository(OrderStatusHistory).insert({
      companyId: order.companyId,
      orderId: order.id,
      previousOrderStatus: order.status,
      newOrderStatus: order.status,
      previousPaymentStatus: order.paymentStatus,
      newPaymentStatus: order.paymentStatus,
      previousShippingStatus: order.shippingStatus,
      newShippingStatus: order.shippingStatus,
      previousFiscalStatus: order.fiscalStatus,
      newFiscalStatus: next,
      source: OrderHistorySource.FISCAL,
      externalEventId: null,
      changedByUserId: context.userId,
      reason: 'Nota de homologação da SEFAZ (sem valor fiscal) desconsiderada.',
      metadata: {
        correlationId: context.correlationId,
        source: context.source,
      },
      occurredAt: new Date(),
    });
    const events = m.getRepository(FiscalDocumentEvent);
    await events.save(
      events.create({
        companyId: order.companyId,
        orderId: order.id,
        fiscalDocumentId: doc.id,
        source: context.source,
        action: 'HOMOLOGATION_WITHDRAWN',
        previousStatus: order.fiscalStatus,
        newStatus: next,
        details: null,
        performedBy: context.userId,
        correlationId: context.correlationId,
      }),
    );
    withdrawn++;
  }
  return withdrawn;
}
