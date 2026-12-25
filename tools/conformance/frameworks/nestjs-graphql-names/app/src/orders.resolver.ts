import {
  Args,
  ID,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";

import { Order } from "./models";

const ORDERS: Order[] = [{ id: "ord-1", title: "Tea" }];

@Resolver(() => Order)
export class OrdersResolver {
  @Query(() => Order, { name: "order", nullable: true })
  findOrder(@Args("id", { type: () => ID }) id: string): Order | null {
    return ORDERS.find((order) => order.id === id) ?? null;
  }

  @Mutation(() => Order, { name: "placeOrder" })
  createOrder(@Args("title", { type: () => String }) title: string): Order {
    return { id: "ord-2", title };
  }

  @ResolveField(() => String, { name: "summary" })
  formatSummary(@Parent() order: Order): string {
    return `${order.id}: ${order.title}`;
  }
}
