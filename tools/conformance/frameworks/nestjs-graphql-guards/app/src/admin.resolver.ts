import { UseGuards } from "@nestjs/common";
import { Int, Query, Resolver } from "@nestjs/graphql";

import { AuthGuard } from "./auth.guard";

@Resolver()
@UseGuards(AuthGuard)
export class AdminResolver {
  @Query(() => String)
  auditLog(): string {
    return "ok";
  }

  @Query(() => Int)
  pendingCount(): number {
    return 3;
  }
}
