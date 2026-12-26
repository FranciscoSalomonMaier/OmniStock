import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { ChannelInvoicingStatus } from './entities/fiscal-channel-setting.entity';

export class FiscalChannelQueryDto {
  @ApiProperty({
    required: false,
    description: 'Tipo logístico do marketplace, ex.: fulfillment',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z_]{1,40}$/)
  logisticType?: string;
}
export class UpdateFiscalChannelDto {
  @ApiProperty({ enum: ChannelInvoicingStatus })
  @IsIn(Object.values(ChannelInvoicingStatus))
  invoicingStatus!: ChannelInvoicingStatus;
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
  @ApiProperty({
    required: false,
    description: 'Versão lida; omitida na primeira configuração',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
  @ApiProperty({ required: true })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}
export class UpdateFiscalIssuanceDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}
export class MarketplaceProductsQueryDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsUUID()
  connectionId?: string;
  @ApiProperty({ required: false })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  onlyIncomplete?: boolean;
  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;
  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
