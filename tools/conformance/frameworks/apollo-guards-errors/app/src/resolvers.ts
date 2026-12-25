import { GraphQLError } from "graphql";

import { type ShopContext, signedIn } from "./auth.js";

export interface OrderRecord {
  id: string;
}

export const resolvers = {
  Query: {
    account: signedIn(
      (_parent: unknown, _args: unknown, context: ShopContext) => {
        return `account:${context.user}`;
      },
    ),
    order(_parent: unknown, args: { id: string }): OrderRecord {
      return { id: args.id };
    },
    shopName(): string {
      return "Shop";
    },
    checkCoupon(
      _parent: unknown,
      args: { code: string },
    ): string | GraphQLError {
      if (args.code !== "SAVE10") {
        return new GraphQLError("Invalid coupon");
      }
      return "10% off";
    },
  },
  Order: {
    total(parent: OrderRecord): number {
      if (parent.id === "broken") {
        throw new GraphQLError("Total unavailable");
      }
      return 42;
    },
  },
};
