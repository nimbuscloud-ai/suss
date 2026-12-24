import { Body, Controller, Post } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";

import { Booking } from "./entities.js";

import type { DataSource } from "typeorm";

export class FullyBooked extends Error {}

@Controller("bookings")
export class BookingsController {
  constructor(@InjectDataSource() private readonly source: DataSource) {}

  // The error undoes the write and reaches the caller.
  @Post("fail")
  async bookAndFail(@Body("place") place: string) {
    await this.source.transaction(async (manager) => {
      await manager.save(Booking, { place });
      throw new FullyBooked();
    });
  }

  @Post()
  async book(@Body("place") place: string) {
    await this.source.transaction(async (manager) => {
      await manager.save(Booking, { place });
    });
  }
}
