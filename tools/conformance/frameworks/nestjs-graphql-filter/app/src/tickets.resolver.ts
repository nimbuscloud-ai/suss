import { Query, Resolver } from "@nestjs/graphql";

import { LateOrderError, SoldOutError } from "./errors";

@Resolver()
export class TicketsResolver {
  @Query(() => String)
  ticket() {
    throw new SoldOutError("No seats");
  }

  @Query(() => String)
  refund() {
    throw new LateOrderError("Too late");
  }
}
