import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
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
import {
  ConfirmIssuanceDto,
  FiscalDocumentsQueryDto,
  FiscalIssuanceQueryDto,
} from './fiscal-documents.dto';
import { FiscalDocumentsService } from './fiscal-documents.service';
import { FiscalIssuanceRequestService } from './fiscal-issuance-request.service';
import { FiscalIssuanceService } from './fiscal-issuance.service';
import { FiscalExceptionFilter } from './fiscal-exception.filter';
import {
  FiscalPermissionsGuard,
  RequireFiscalPermission,
} from './fiscal-permissions';
import { FiscalSyncSource } from './fiscal-sync.jobs';
import { FiscalXmlService } from './fiscal-xml.service';
import type { Response } from 'express';

@ApiTags('Fiscal')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Company-Id', required: true })
@UseGuards(JwtAuthGuard, CompanyGuard, FiscalPermissionsGuard)
@UseFilters(FiscalExceptionFilter)
@Controller('fiscal')
export class FiscalDocumentsController {
  constructor(
    private documents: FiscalDocumentsService,
    private xml: FiscalXmlService,
    private issuance: FiscalIssuanceService,
    private issuanceRequests: FiscalIssuanceRequestService,
  ) {}
  /** Authorized NF-e XML of a document of the current company. */
  @Get('documents/:documentId/xml')
  @RequireFiscalPermission('fiscal.documents.download_xml')
  @ApiOperation({ summary: 'downloadFiscalDocumentXml' })
  async downloadXml(
    @CurrentMembership() m: CompanyMember,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.xml.download(m.companyId, documentId, m.userId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(file.data, {
      type: 'application/xml; charset=utf-8',
      disposition: `attachment; filename="${file.filename}"`,
      length: file.data.length,
    });
  }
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
  async order(
    @CurrentMembership() m: CompanyMember,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    const issuance = await this.issuanceRequests.status(m.companyId, orderId);
    return {
      ...(await this.documents.orderView(
        m.companyId,
        orderId,
        issuance.enabled,
      )),
      issuance,
    };
  }
  /**
   * Issues a REAL invoice at the marketplace. Refused unless the general and
   * the account switches are on; both are off by default.
   */
  @Post('orders/:orderId/issue')
  @HttpCode(200)
  @RequireFiscalPermission('fiscal.documents.issue')
  @ApiOperation({ summary: 'issueOrderInvoice' })
  issue(
    @CurrentMembership() m: CompanyMember,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() d: ConfirmIssuanceDto,
  ) {
    return this.issuanceRequests.request(m.companyId, orderId, m.userId, d);
  }
  /** Paid orders without invoice and what Omni already knows about each. */
  @Get('issuance')
  @RequireFiscalPermission('fiscal.documents.read')
  @ApiOperation({ summary: 'listOrdersWithoutInvoice' })
  withoutInvoice(
    @CurrentMembership() m: CompanyMember,
    @Query() q: FiscalIssuanceQueryDto,
  ) {
    return this.issuance.list(m.companyId, q.page, q.limit);
  }
  /** Read-only checks at the marketplace. Never issues an invoice. */
  @Post('orders/:orderId/issuance-check')
  @HttpCode(200)
  @RequireFiscalPermission('fiscal.documents.sync')
  @ApiOperation({ summary: 'checkOrderIssuance' })
  checkIssuance(
    @CurrentMembership() m: CompanyMember,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.issuance.check(m.companyId, orderId, m.userId);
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
