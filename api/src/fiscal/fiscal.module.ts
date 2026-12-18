import { Module } from '@nestjs/common';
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
  imports: [CompaniesModule],
  controllers: [FiscalController, FiscalChannelsController],
  providers: [
    FiscalService,
    FiscalReadinessService,
    FiscalPermissionsGuard,
    MercadoLivreFiscalProvider,
    FiscalProviderRegistry,
    FiscalChannelsService,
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
