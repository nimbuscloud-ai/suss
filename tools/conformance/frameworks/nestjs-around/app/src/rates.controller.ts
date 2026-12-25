import { Controller, UseGuards } from "@nestjs/common";
import { MessagePattern, Payload } from "@nestjs/microservices";

import { KnownBanksGuard, type RatesQuery, SignedInGuard } from "./around";

// The guard on the class runs before the one on the method.
@Controller()
@UseGuards(SignedInGuard)
export class RatesController {
  @MessagePattern("rates.fetch")
  @UseGuards(KnownBanksGuard)
  fetchRates(@Payload() query: RatesQuery) {
    return { bank: query.bank, rates: [3, 4] };
  }

  @MessagePattern("rates.show")
  showRates(@Payload() query: RatesQuery) {
    return { bank: query.bank };
  }
}

@Controller()
export class BanksController {
  @MessagePattern("banks.find")
  findBank(@Payload() query: RatesQuery) {
    return { bank: query.bank };
  }
}
