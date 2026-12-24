import { Body, Controller, Post } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";

import { Basket } from "./entities.js";

import type { Repository } from "typeorm";

@Controller("baskets")
export class BasketsController {
  constructor(
    @InjectRepository(Basket) private readonly baskets: Repository<Basket>,
  ) {}

  // The relation cascades, so the item is written with the basket.
  @Post()
  async fillBasket(@Body("sku") sku: string) {
    await this.baskets.save({ owner: "Ada", items: [{ sku }] });
  }
}
