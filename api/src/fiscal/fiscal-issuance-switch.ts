import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * General switch of the invoice issuance. Off unless the server says exactly
 * `true`; each account has its own switch on top of it.
 */
@Injectable()
export class FiscalIssuanceSwitch {
  constructor(private readonly config: ConfigService) {}
  get on() {
    return this.config.get<boolean>('FISCAL_ISSUANCE_ENABLED') === true;
  }
}
