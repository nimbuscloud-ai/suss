import { Controller, Param, Post } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";

import { Invoice } from "./entities.js";

import type { Repository } from "typeorm";

@Controller("invoices")
export class InvoicesController {
  constructor(
    @InjectRepository(Invoice) private readonly invoices: Repository<Invoice>,
  ) {}

  // save writes the column that changed since the invoice was read.
  @Post(":id/pay")
  async payInvoice(@Param("id") id: number) {
    const invoice = await this.invoices.findOneBy({ id });
    if (invoice === null) {
      return;
    }

    invoice.status = "paid";
    await this.invoices.save(invoice);
  }
}
