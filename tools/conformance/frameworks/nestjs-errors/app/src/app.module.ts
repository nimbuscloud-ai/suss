import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";

import { LedgerFilter } from "./filters";
import {
  ChangesController,
  GuardedController,
  ReadsController,
  TwoFiltersController,
  TwoLevelsController,
} from "./handled.controller";
import { RaisedController } from "./raised.controller";

@Module({
  controllers: [
    RaisedController,
    TwoFiltersController,
    TwoLevelsController,
    ReadsController,
    ChangesController,
    GuardedController,
  ],
  providers: [{ provide: APP_FILTER, useClass: LedgerFilter }],
})
export class AppModule {}
