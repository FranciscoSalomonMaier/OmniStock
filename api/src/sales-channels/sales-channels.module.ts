import { MarketplaceWebhookDispatcher } from '../marketplace-connectors/webhooks/marketplace-webhook.dispatcher';
import { MarketplaceWebhookService } from '../marketplace-connectors/webhooks/marketplace-webhook.service';
import { MercadoLivreWebhookAdapter } from '../marketplace-connectors/webhooks/mercado-livre-webhook.adapter';
import { MercadoLivreWebhookDispatcher } from '../marketplace-connectors/webhooks/mercado-livre-webhook.dispatcher';
import {
  MarketplaceWebhookWorker,
  MarketplaceWebhookPublisher,
} from '../marketplace-connectors/webhooks/marketplace-webhook.worker';
import { MarketplaceWebhookAdminController } from '../marketplace-connectors/webhooks/marketplace-webhook-admin.controller';
import { WEBHOOK_QUEUE } from '../marketplace-connectors/webhooks/webhook.contracts';
import { ProductBundlesModule } from '../product_bundles/product_bundles.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { CompaniesModule } from '../companies/companies.module';
import { MarketplaceConnectorRegistry } from '../marketplace-connectors/core/marketplace-connector.registry';
import { MarketplaceCredentialProvider } from '../marketplace-connectors/core/marketplace-credential.provider';
import { MarketplaceIntegrationService } from '../marketplace-connectors/marketplace-integration.service';
import { MercadoLivreConnector } from '../marketplace-connectors/mercado-livre/mercado-livre.connector';
import { MercadoLivreShipmentTypeService } from '../marketplace-connectors/mercado-livre/mercado-livre-shipment-type.service';
import { MercadoLivreApiClient } from '../marketplace-connectors/mercado-livre/mercado-livre-api.client';
import { MercadoLivreIntegrationService } from '../marketplace-connectors/mercado-livre/mercado-livre-integration.service';
import { MercadoLivreController } from '../marketplace-connectors/mercado-livre/mercado-livre.controller';
import { OAuthAuthorizationState } from '../marketplace-connectors/mercado-livre/entities/oauth-authorization-state.entity';
import { MarketplaceListing } from '../marketplace-connectors/mercado-livre/entities/marketplace-listing.entity';
import { MarketplaceOrderImport } from '../marketplace-connectors/mercado-livre/entities/marketplace-order-import.entity';
import { MarketplaceOrderImportItem } from '../marketplace-connectors/mercado-livre/entities/marketplace-order-import-item.entity';
import { MarketplaceSyncRun } from '../marketplace-connectors/mercado-livre/entities/marketplace-sync-run.entity';
import { MarketplaceNotification } from '../marketplace-connectors/mercado-livre/entities/marketplace-notification.entity';
import { MERCADO_LIVRE_QUEUE } from '../marketplace-connectors/mercado-livre/mercado-livre.jobs';
import { MercadoLivreSyncService } from '../marketplace-connectors/mercado-livre/mercado-livre-sync.service';
import { MercadoLivreProcessor } from '../marketplace-connectors/mercado-livre/mercado-livre.processor';
import { MercadoLivreListingRefreshService } from '../marketplace-connectors/mercado-livre/mercado-livre-listing-refresh.service';
import { MercadoLivreWebhookService } from '../marketplace-connectors/mercado-livre/mercado-livre-webhook.service';
import { MercadoLivreWebhookController } from '../marketplace-connectors/mercado-livre/mercado-livre-webhook.controller';
import { MercadoLivreOperationsService } from '../marketplace-connectors/mercado-livre/mercado-livre-operations.service';
import { ShopeeConnector } from '../marketplace-connectors/shopee/shopee.connector';
import { AmazonConnector } from '../marketplace-connectors/amazon/amazon.connector';
import { MagaluConnector } from '../marketplace-connectors/magalu/magalu.connector';
import { SalesChannelConnection } from './entities/sales-channel-connection.entity';
import { SalesChannelCredential } from './entities/sales-channel-credential.entity';
import { SalesChannel } from './entities/sales-channel.entity';
import {
  SalesChannelConnectionsController,
  SalesChannelsCatalogController,
} from './sales-channels.controller';
import { SalesChannelCredentialsService } from './sales-channel-credentials.service';
import { SalesChannelsService } from './sales-channels.service';
import { TokenEncryptionService } from './token-encryption.service';
import { OrdersModule } from '../orders/orders.module';
import { Order } from '../orders/entities/order.entity';
import {
  MarketplaceWebhookEvent,
  MarketplaceOrderSyncState,
} from '../orders/entities/marketplace-webhook-event.entity';
import {
  MARKETPLACE_ORDER_DEAD_LETTER_QUEUE,
  MARKETPLACE_ORDER_IMPORT_QUEUE,
  MARKETPLACE_ORDER_RECONCILIATION_QUEUE,
} from '../marketplace-connectors/orders/marketplace-order.jobs';
import { MarketplaceOrderQueueService } from '../marketplace-connectors/orders/marketplace-order-queue.service';
import { MarketplaceOrderProcessor } from '../marketplace-connectors/orders/marketplace-order.processor';
import {
  MarketplaceOrderReconciliationProcessor,
  MarketplaceOrderScheduleService,
} from '../marketplace-connectors/orders/marketplace-order-reconciliation.processor';
import { MarketplaceOrderAdminController } from '../marketplace-connectors/orders/marketplace-order-admin.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      SalesChannel,
      SalesChannelConnection,
      SalesChannelCredential,
      OAuthAuthorizationState,
      MarketplaceListing,
      MarketplaceOrderImport,
      MarketplaceOrderImportItem,
      MarketplaceSyncRun,
      MarketplaceNotification,
      MarketplaceWebhookEvent,
      MarketplaceOrderSyncState,
      Order,
    ]),
    CompaniesModule,
    OrdersModule,
    ProductBundlesModule,
    BullModule.registerQueue({ name: WEBHOOK_QUEUE }),
    BullModule.registerQueue({ name: MERCADO_LIVRE_QUEUE }),
    BullModule.registerQueue(
      { name: MARKETPLACE_ORDER_IMPORT_QUEUE },
      { name: MARKETPLACE_ORDER_RECONCILIATION_QUEUE },
      { name: MARKETPLACE_ORDER_DEAD_LETTER_QUEUE },
    ),
  ],
  controllers: [
    SalesChannelsCatalogController,
    SalesChannelConnectionsController,
    MercadoLivreController,
    MercadoLivreWebhookController,
    MarketplaceOrderAdminController,
    MarketplaceWebhookAdminController,
  ],
  providers: [
    SalesChannelsService,
    SalesChannelCredentialsService,
    TokenEncryptionService,
    MarketplaceCredentialProvider,
    MarketplaceIntegrationService,
    MarketplaceConnectorRegistry,
    MercadoLivreConnector,
    MercadoLivreApiClient,
    MercadoLivreShipmentTypeService,
    MercadoLivreIntegrationService,
    MercadoLivreSyncService,
    MercadoLivreProcessor,
    MercadoLivreListingRefreshService,
    MercadoLivreWebhookService,
    MarketplaceWebhookService,
    MercadoLivreWebhookAdapter,
    MercadoLivreWebhookDispatcher,
    MarketplaceWebhookDispatcher,
    MarketplaceWebhookWorker,
    MarketplaceWebhookPublisher,
    MercadoLivreOperationsService,
    ShopeeConnector,
    AmazonConnector,
    MagaluConnector,
    MarketplaceOrderQueueService,
    MarketplaceOrderProcessor,
    MarketplaceOrderReconciliationProcessor,
    MarketplaceOrderScheduleService,
  ],
  exports: [
    SalesChannelsService,
    SalesChannelCredentialsService,
    MarketplaceCredentialProvider,
    MarketplaceIntegrationService,
    MarketplaceConnectorRegistry,
    MercadoLivreIntegrationService,
    MercadoLivreApiClient,
    MercadoLivreListingRefreshService,
  ],
})
export class SalesChannelsModule {}
