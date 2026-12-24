import { Injectable, Logger } from '@nestjs/common';
import { DataSource, IsNull, Not } from 'typeorm';
import { OrderShipment } from '../../orders/entities/order.entity';
import { SalesChannelConnection } from '../../sales-channels/entities/sales-channel-connection.entity';
import { SalesChannelCode } from '../../sales-channels/enums/sales-channel.enums';
import { MarketplaceConnectorError } from '../core/marketplace-errors';
import { MercadoLivreApiClient } from './mercado-livre-api.client';
import { MercadoLivreIntegrationService } from './mercado-livre-integration.service';
import {
  isShipmentUnsettled,
  shipmentLogisticType,
  shipmentMode,
  shipmentSenderId,
} from './mercado-livre-shipment';

export type ShipmentTypeOutcome =
  'FILLED' | 'NOTHING_TO_FILL' | 'NOT_AVAILABLE' | 'FAILED';

/**
 * The order payload has no logistic type (Full, agency, Flex...): it comes
 * from the shipment. Reads it once per shipment and stores only that; the
 * shipping status keeps coming from the shipment notifications.
 */
@Injectable()
export class MercadoLivreShipmentTypeService {
  private readonly log = new Logger(MercadoLivreShipmentTypeService.name);
  constructor(
    private readonly db: DataSource,
    private readonly api: MercadoLivreApiClient,
    private readonly tokens: MercadoLivreIntegrationService,
  ) {}

  async fill(
    connection: SalesChannelConnection,
    orderId: string,
  ): Promise<ShipmentTypeOutcome> {
    if (connection.channel?.code !== SalesChannelCode.MERCADO_LIVRE)
      return 'NOTHING_TO_FILL';
    const repo = this.db.getRepository(OrderShipment);
    const pending = await repo.findOneBy({
      companyId: connection.companyId,
      orderId,
      externalShipmentId: Not(IsNull()),
      logisticType: IsNull(),
    });
    if (!pending?.externalShipmentId) return 'NOTHING_TO_FILL';
    const { accessToken } = await this.tokens.validTokens(connection);
    const shipment = await this.api.getShipment(
      accessToken!,
      pending.externalShipmentId,
    );
    if (shipmentSenderId(shipment) !== connection.externalAccountId)
      throw new MarketplaceConnectorError(
        'RESOURCE_NOT_FOUND',
        'Envio não corresponde à conta.',
      );
    const logisticType = shipmentLogisticType(shipment);
    if (!logisticType || isShipmentUnsettled(shipment)) return 'NOT_AVAILABLE';
    // A notification may have stored it meanwhile: never overwrite.
    await repo.update(
      { id: pending.id, logisticType: IsNull() },
      { logisticType, shippingMode: shipmentMode(shipment) },
    );
    return 'FILLED';
  }

  /** For the import: a missing type must never fail or delay the order. */
  async tryFill(
    connection: SalesChannelConnection,
    orderId: string,
  ): Promise<ShipmentTypeOutcome> {
    try {
      return await this.fill(connection, orderId);
    } catch (error) {
      this.log.warn({
        event: 'marketplace.shipment_type.failed',
        companyId: connection.companyId,
        marketplaceAccountId: connection.id,
        orderId,
        errorCode:
          error instanceof MarketplaceConnectorError
            ? error.code
            : 'UNKNOWN_ERROR',
      });
      return 'FAILED';
    }
  }
}
