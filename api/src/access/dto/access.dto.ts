import { Transform } from 'class-transformer';
import { IsEmail, IsIn } from 'class-validator';
import { AccessStatus } from '../../common/enums/access-status.enum';

export class CreateInviteDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'E-mail inválido' })
  email: string;
}

export class UpdateAccessDto {
  @IsIn([AccessStatus.APPROVED, AccessStatus.BLOCKED], {
    message: 'Situação inválida',
  })
  status: AccessStatus.APPROVED | AccessStatus.BLOCKED;
}
