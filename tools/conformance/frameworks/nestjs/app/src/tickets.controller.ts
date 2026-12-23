import { Controller, Get } from "@nestjs/common";

@Controller({ path: "tickets", version: "2" })
export class TicketsController {
  @Get()
  prices() {
    return { adult: 12 };
  }
}
