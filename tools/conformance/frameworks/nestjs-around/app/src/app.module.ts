import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";

import { ClosedBanksInterceptor } from "./around";
import { BanksController, RatesController } from "./rates.controller";

@Module({
  controllers: [RatesController, BanksController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: ClosedBanksInterceptor }],
})
export class AppModule {}
