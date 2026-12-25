import { UseGuards } from "@nestjs/common";
import { Query, Resolver } from "@nestjs/graphql";

import { AuthGuard } from "./auth.guard";

@Resolver()
export class CatalogResolver {
  @Query(() => String)
  @UseGuards(AuthGuard)
  secretNote(): string {
    return "secret";
  }

  @Query(() => String)
  publicNote(): string {
    return "open";
  }
}
