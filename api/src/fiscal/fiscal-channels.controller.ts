import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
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
import {
  FiscalChannelQueryDto,
  MarketplaceProductsQueryDto,
  UpdateFiscalChannelDto,
  UpdateFiscalIssuanceDto,
} from './fiscal-channels.dto';
import { FiscalChannelsService } from './fiscal-channels.service';
import { FiscalExceptionFilter } from './fiscal-exception.filter';
import {
  FiscalPermissionsGuard,
  RequireFiscalPermission,
} from './fiscal-permissions';

@ApiTags('Fiscal')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Company-Id', required: true })
@UseGuards(JwtAuthGuard, CompanyGuard, FiscalPermissionsGuard)
@UseFilters(FiscalExceptionFilter)
@Controller('fiscal')
export class FiscalChannelsController {
  constructor(private channels: FiscalChannelsService) {}
  @Get('channels')
  @RequireFiscalPermission('fiscal.channels.read')
  @ApiOperation({ summary: 'listFiscalChannels' })
  list(
    @CurrentMembership() m: CompanyMember,
    @Query() q: FiscalChannelQueryDto,
  ) {
    return this.channels.list(m.companyId, q.logisticType ?? null);
  }
  @Get('channels/:connectionId')
  @RequireFiscalPermission('fiscal.channels.read')
  @ApiOperation({ summary: 'getFiscalChannel' })
  get(
    @CurrentMembership() m: CompanyMember,
    @Param('connectionId', ParseUUIDPipe) id: string,
    @Query() q: FiscalChannelQueryDto,
  ) {
    return this.channels.get(m.companyId, id, q.logisticType ?? null);
  }
  @Put('channels/:connectionId')
  @RequireFiscalPermission('fiscal.channels.manage')
  @ApiOperation({ summary: 'updateFiscalChannel' })
  update(
    @CurrentMembership() m: CompanyMember,
    @Param('connectionId', ParseUUIDPipe) id: string,
    @Body() d: UpdateFiscalChannelDto,
  ) {
    return this.channels.update(m.companyId, m.userId, id, d);
  }
  /** Account switch of the issuance. Only works with the general one on. */
  @Put('channels/:connectionId/issuance')
  @RequireFiscalPermission('fiscal.documents.issue')
  @ApiOperation({ summary: 'updateFiscalChannelIssuance' })
  updateIssuance(
    @CurrentMembership() m: CompanyMember,
    @Param('connectionId', ParseUUIDPipe) id: string,
    @Body() d: UpdateFiscalIssuanceDto,
  ) {
    return this.channels.updateIssuance(m.companyId, m.userId, id, d);
  }
  @Get('marketplace-products')
  @RequireFiscalPermission('fiscal.products.read')
  @ApiOperation({ summary: 'marketplaceProductFiscalData' })
  products(
    @CurrentMembership() m: CompanyMember,
    @Query() q: MarketplaceProductsQueryDto,
  ) {
    return this.channels.marketplaceProducts(m.companyId, q);
  }
}
