import { Body, Controller, Post } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";

import { Refund } from "./entities.js";

import type { Repository } from "typeorm";

@Controller("refunds")
export class RefundsController {
  constructor(
    @InjectRepository(Refund) private readonly refunds: Repository<Refund>,
  ) {}

  // A listener throws for a refund above 100, and nothing is written.
  @Post()
  async createRefund(@Body("amount") amount: number) {
    await this.refunds.save(this.refunds.create({ amount }));
  }
}
