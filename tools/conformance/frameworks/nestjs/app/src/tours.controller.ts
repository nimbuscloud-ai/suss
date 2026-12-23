import { Controller, Get } from "@nestjs/common";

abstract class CountedController {
  @Get("count")
  count() {
    return { count: 3 };
  }
}

@Controller("tours")
export class ToursController extends CountedController {
  @Get()
  findAll() {
    return { tours: ["dock", "tower"] };
  }
}
