import { Module } from "@nestjs/common";

import { AppController } from "./app.controller";
import { ExhibitsController } from "./exhibits.controller";
import { ExhibitsService } from "./exhibits.service";
import { maintenance } from "./maintenance.middleware";
import { TicketsController } from "./tickets.controller";
import { ToursController } from "./tours.controller";

import type { MiddlewareConsumer, NestModule } from "@nestjs/common";

@Module({
  controllers: [
    AppController,
    ExhibitsController,
    TicketsController,
    ToursController,
  ],
  providers: [ExhibitsService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(maintenance).forRoutes(ToursController);
  }
}
