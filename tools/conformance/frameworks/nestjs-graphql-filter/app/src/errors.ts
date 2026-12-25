import { Catch } from "@nestjs/common";
import { GraphQLError } from "graphql";

import type { GqlExceptionFilter } from "@nestjs/graphql";

export class SoldOutError extends Error {}

export class LateOrderError extends Error {}

/** The module provides it for every resolver. It takes one class of error. */
@Catch(SoldOutError)
export class SoldOutFilter implements GqlExceptionFilter {
  catch(_error: SoldOutError) {
    return new GraphQLError("Come back next week");
  }
}
