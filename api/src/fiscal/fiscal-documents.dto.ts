import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { FiscalStatus } from '../orders/enums/order.enums';

export class FiscalIssuanceQueryDto {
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

export class FiscalDocumentsQueryDto {
  @ApiProperty({ required: false, enum: FiscalStatus })
  @IsOptional()
  @IsIn(Object.values(FiscalStatus))
  status?: FiscalStatus;
  @ApiProperty({ required: false })
  @IsOptional()
  @IsUUID()
  connectionId?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsDateString() from?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsDateString() to?: string;
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,30}$/)
  invoiceNumber?: string;
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Matches(/^[\w-]{1,100}$/)
  orderNumber?: string;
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
