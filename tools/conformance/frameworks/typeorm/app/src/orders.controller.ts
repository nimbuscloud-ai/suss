import { Body, Controller, Patch, Post } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";

import { Order } from "./entities.js";

import type { Repository } from "typeorm";

@Controller("orders")
export class OrdersController {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
  ) {}

  // A listener in the base class fills in the slug.
  @Post()
  async createOrder(@Body("title") title: string) {
    await this.orders.save(this.orders.create({ title }));
  }

  // update skips the listeners, so the slug keeps its old value.
  @Patch()
  async renameOrders(@Body("title") title: string) {
    await this.orders.update({ slug: "green-tea" }, { title });
  }
}
