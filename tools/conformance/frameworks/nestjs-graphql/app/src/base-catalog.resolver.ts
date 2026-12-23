import { BadRequestException } from "@nestjs/common";
import { Args, Query } from "@nestjs/graphql";

export abstract class BaseCatalogResolver {
  @Query(() => String)
  deskHours(@Args("desk") desk: string): string {
    if (desk === "closed") {
      throw new BadRequestException("Desk is closed");
    }
    return "09:00 to 17:00";
  }
}
