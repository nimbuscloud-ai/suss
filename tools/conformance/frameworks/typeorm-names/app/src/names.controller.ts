import { Controller, Get, Post } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";

import { Basket, Order, Ticket } from "./entities.js";

import type { Repository } from "typeorm";

@Controller("names")
export class NamesController {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(Ticket, "shop")
    private readonly tickets: Repository<Ticket>,
    @InjectRepository(Basket) private readonly baskets: Repository<Basket>,
  ) {}

  @Post("orders")
  async createOrder(title: string) {
    return this.orders.save(this.orders.create({ title }));
  }

  @Get("orders")
  async listOrders() {
    return this.orders.find();
  }

  @Post("tickets")
  async createTicket(code: string) {
    return this.tickets.save(this.tickets.create({ code }));
  }

  @Get("tickets")
  async listTickets() {
    return this.tickets.find();
  }

  @Get("baskets/items")
  async listBasketItems() {
    return this.baskets.find({ relations: { items: true } });
  }
}
