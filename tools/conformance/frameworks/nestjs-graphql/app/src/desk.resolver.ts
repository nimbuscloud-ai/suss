import { Args, ID, Query, Resolver } from "@nestjs/graphql";

import { BaseCatalogResolver } from "./base-catalog.resolver";
import { StoreService } from "./store.service";

@Resolver()
export class DeskResolver extends BaseCatalogResolver {
  constructor(private readonly store: StoreService) {
    super();
  }

  @Query(() => String, { nullable: true })
  curatorNote(@Args("exhibitId", { type: () => ID }) exhibitId: string) {
    const note = this.store.readNote(exhibitId);
    if (note !== undefined) {
      return note;
    }
  }
}
