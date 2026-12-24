import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { BasketsController } from "./baskets.controller.js";
import { BookingsController } from "./bookings.controller.js";
import {
  Basket,
  BasketItem,
  Booking,
  Invoice,
  Member,
  Order,
  Refund,
} from "./entities.js";
import { InvoicesController } from "./invoices.controller.js";
import { MembersController } from "./members.controller.js";
import { OrdersController } from "./orders.controller.js";
import { RefundsController } from "./refunds.controller.js";
import { sqlLog } from "./sqlLog.js";

const entities = [Basket, BasketItem, Booking, Invoice, Member, Order, Refund];

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: "sqljs",
      entities,
      synchronize: true,
      logger: sqlLog,
      logging: ["query"],
    }),
    TypeOrmModule.forFeature(entities),
  ],
  controllers: [
    BasketsController,
    BookingsController,
    InvoicesController,
    MembersController,
    OrdersController,
    RefundsController,
  ],
})
export class AppModule {}
