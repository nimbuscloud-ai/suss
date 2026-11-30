import { Controller, Get, Param, Post } from "@nestjs/common";

import { OrchardService } from "./orchard.service";

@Controller("orchards")
export class OrchardController {
  constructor(private readonly orchards: OrchardService) {}

  @Get(":id")
  read(@Param("id") id: string) {
    return this.orchards.find(id);
  }

  @Post(":id/prune")
  prune(@Param("id") id: string) {
    return this.orchards.prune(id);
  }
}
