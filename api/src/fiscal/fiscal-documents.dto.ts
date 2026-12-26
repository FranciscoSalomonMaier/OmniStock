import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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

/** What the person saw and confirmed; must still match at the time to send. */
export class ConfirmIssuanceDto {
  @ApiProperty({ type: [String], description: 'Pedidos cobertos pela nota' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID(undefined, { each: true })
  orderIds!: string[];
  @ApiProperty({ example: '26.78' })
  @IsString()
  @Matches(/^\d{1,13}\.\d{2}$/)
  totalAmount!: string;
}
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
