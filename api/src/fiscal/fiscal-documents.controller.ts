import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentMembership } from '../companies/decorators/current-membership.decorator';
import { CompanyMember } from '../companies/entities/company-member.entity';
import { CompanyGuard } from '../companies/guards/company.guard';
import { FiscalDocumentsQueryDto } from './fiscal-documents.dto';
import { FiscalDocumentsService } from './fiscal-documents.service';
import { FiscalExceptionFilter } from './fiscal-exception.filter';
import {
  FiscalPermissionsGuard,
  RequireFiscalPermission,
} from './fiscal-permissions';
import { FiscalSyncSource } from './fiscal-sync.jobs';

@ApiTags('Fiscal')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Company-Id', required: true })
@UseGuards(JwtAuthGuard, CompanyGuard, FiscalPermissionsGuard)
@UseFilters(FiscalExceptionFilter)
@Controller('fiscal')
export class FiscalDocumentsController {
  constructor(private documents: FiscalDocumentsService) {}
  @Get('documents')
  @RequireFiscalPermission('fiscal.documents.read')
  @ApiOperation({ summary: 'listFiscalDocuments' })
  list(
    @CurrentMembership() m: CompanyMember,
    @Query() q: FiscalDocumentsQueryDto,
  ) {
    return this.documents.list(m.companyId, q);
  }
  @Get('orders/:orderId')
  @RequireFiscalPermission('fiscal.documents.read')
  @ApiOperation({ summary: 'orderFiscalView' })
  order(
    @CurrentMembership() m: CompanyMember,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.documents.orderView(m.companyId, orderId);
  }
  /** Read-only query at the marketplace. Never issues an invoice. */
  @Post('orders/:orderId/sync')
  @HttpCode(200)
  @RequireFiscalPermission('fiscal.documents.sync')
  @ApiOperation({ summary: 'syncOrderInvoice' })
  sync(
    @CurrentMembership() m: CompanyMember,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.documents.syncOrder(m.companyId, orderId, {
      source: FiscalSyncSource.MANUAL,
      userId: m.userId,
    });
  }
}
