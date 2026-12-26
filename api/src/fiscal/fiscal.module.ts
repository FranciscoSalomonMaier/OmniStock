import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { SalesChannelsModule } from '../sales-channels/sales-channels.module';
import { FiscalDocumentsController } from './fiscal-documents.controller';
import { FiscalDocumentsService } from './fiscal-documents.service';
import {
  FiscalCredentials,
  MarketplaceFiscalCredentials,
} from './fiscal-credentials';
import {
  FiscalSyncProcessor,
  FiscalSyncQueueService,
  FiscalSyncScheduleService,
} from './fiscal-sync.processor';
import {
  FISCAL_SYNC_QUEUE,
  FiscalLookupScheduler,
  FiscalXmlScheduler,
} from './fiscal-sync.jobs';
import { FiscalIssuanceRequestService } from './fiscal-issuance-request.service';
import { FiscalIssuanceSwitch } from './fiscal-issuance-switch';
import { FiscalIssuanceService } from './fiscal-issuance.service';
import { FiscalXmlService } from './fiscal-xml.service';
import { FiscalStorageService } from './fiscal-storage.service';
import { CompaniesModule } from '../companies/companies.module';
import { FiscalController } from './fiscal.controller';
import { FiscalChannelsController } from './fiscal-channels.controller';
import { FiscalChannelsService } from './fiscal-channels.service';
import {
  FiscalService,
  DisabledFiscalNumberReservationService,
} from './fiscal.service';
import { FiscalReadinessService } from './fiscal-readiness.service';
import { FiscalPermissionsGuard } from './fiscal-permissions';
import { FiscalNumberReservationService } from './fiscal.contracts';
import { FiscalProviderRegistry } from './providers/fiscal-provider.registry';
import { MercadoLivreFiscalProvider } from './providers/mercado-livre-fiscal.provider';
@Module({
  imports: [
    CompaniesModule,
    SalesChannelsModule,
    BullModule.registerQueue({ name: FISCAL_SYNC_QUEUE }),
  ],
  controllers: [
    FiscalController,
    FiscalChannelsController,
    FiscalDocumentsController,
  ],
  providers: [
    FiscalService,
    FiscalReadinessService,
    FiscalPermissionsGuard,
    MercadoLivreFiscalProvider,
    FiscalProviderRegistry,
    FiscalChannelsService,
    FiscalDocumentsService,
    FiscalIssuanceService,
    FiscalIssuanceSwitch,
    FiscalIssuanceRequestService,
    { provide: FiscalCredentials, useClass: MarketplaceFiscalCredentials },
    FiscalSyncQueueService,
    { provide: FiscalXmlScheduler, useExisting: FiscalSyncQueueService },
    { provide: FiscalLookupScheduler, useExisting: FiscalSyncQueueService },
    FiscalStorageService,
    FiscalXmlService,
    FiscalSyncScheduleService,
    FiscalSyncProcessor,
    {
      provide: FiscalNumberReservationService,
      useClass: DisabledFiscalNumberReservationService,
    },
  ],
  exports: [
    FiscalReadinessService,
    FiscalNumberReservationService,
    FiscalProviderRegistry,
  ],
})
export class FiscalModule {}
