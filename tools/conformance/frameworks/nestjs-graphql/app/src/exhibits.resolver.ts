import { BadRequestException } from "@nestjs/common";
import {
  Args,
  ID,
  Int,
  Parent,
  Query,
  ResolveField,
  Resolver,
  Subscription,
} from "@nestjs/graphql";

import { Curator, Exhibit, ListExhibitsArgs } from "./models";
import { StoreService } from "./store.service";

@Resolver(() => Exhibit)
export class ExhibitsResolver {
  constructor(private readonly store: StoreService) {}

  @Query(() => [Exhibit])
  exhibits(@Args() args: ListExhibitsArgs): Exhibit[] {
    return this.store.listExhibits(args.wing);
  }

  @Query(() => Exhibit, { name: "exhibit", nullable: true })
  findExhibit(@Args("id", { type: () => ID }) id: string): Exhibit | null {
    if (id === "") {
      throw new BadRequestException("Exhibit id is required");
    }
    return this.store.findExhibit(id);
  }

  @ResolveField(() => Curator, { nullable: true })
  curator(@Parent() exhibit: Exhibit): Curator | null {
    if (exhibit.curatorId === null) {
      return null;
    }
    return this.store.findCurator(exhibit.curatorId);
  }

  @ResolveField(() => String)
  gallery(
    @Parent() exhibit: Exhibit,
    @Args("floor", { type: () => Int, nullable: true }) floor?: number,
  ): string {
    if (exhibit.closed) {
      throw new BadRequestException("Gallery closed for restoration");
    }
    return `Floor ${floor ?? 1}: ${exhibit.wing}`;
  }

  @Subscription(() => Exhibit)
  exhibitUpdated(@Args("wing", { nullable: true }) _wing?: string) {
    return this.store.listExhibits()[0];
  }
}
