import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Basket, Order, OrderLine, Ticket } from "./entities.js";
import { NamesController } from "./names.controller.js";
import { sqlLog } from "./sqlLog.js";

const mainEntities = [Basket, Order, OrderLine];
const shopEntities = [Ticket];

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: "sqljs",
      entities: mainEntities,
      synchronize: true,
      logger: sqlLog,
      logging: ["query"],
    }),
    TypeOrmModule.forFeature(mainEntities),
    TypeOrmModule.forRoot({
      name: "shop",
      type: "sqljs",
      entityPrefix: "shop_",
      entities: shopEntities,
      synchronize: true,
      logger: sqlLog,
      logging: ["query"],
    }),
    TypeOrmModule.forFeature(shopEntities, "shop"),
  ],
  controllers: [NamesController],
})
export class AppModule {}
