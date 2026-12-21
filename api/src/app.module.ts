import { FiscalModule } from './fiscal/fiscal.module';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { createDatabaseConfig } from './config/database.config';
import { envValidationSchema } from './config/env.validation';
import { HealthController } from './health/health.controller';
import { HealthService } from './health/health.service';
import { AccessModule } from './access/access.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { CompaniesModule } from './companies/companies.module';
import { ProductsModule } from './products/products.module';
import { InventoryModule } from './inventory/inventory.module';
import { SalesChannelsModule } from './sales-channels/sales-channels.module';
import { BullModule } from '@nestjs/bullmq';
import { ProductMarketplaceLinksModule } from './product-marketplace-links/product-marketplace-links.module';
import { OrdersModule } from './orders/orders.module';
import { MarketplaceStockModule } from './marketplace-connectors/stock/marketplace-stock.module';
import { ProductBundlesModule } from './product_bundles/product_bundles.module';
import { ProductBundleComponentsModule } from './product_bundle_components/product_bundle_components.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validationSchema: envValidationSchema,
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: createDatabaseConfig,
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.getOrThrow<string>('REDIS_HOST'),
          port: config.getOrThrow<number>('REDIS_PORT'),
        },
      }),
    }),
    FiscalModule,
    UsersModule,
    AuthModule,
    AccessModule,
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 120 }]),
    CompaniesModule,
    ProductMarketplaceLinksModule,
    ProductsModule,
    InventoryModule,
    OrdersModule,
    SalesChannelsModule,
    MarketplaceStockModule,
    ProductBundlesModule,
    ProductBundleComponentsModule,
  ],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    HealthService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
