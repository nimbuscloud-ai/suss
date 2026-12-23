import { BadRequestException, UseGuards } from "@nestjs/common";
import { Args, ID, Mutation } from "@nestjs/graphql";

import { Pass, ReservePassInput } from "./models";
import { MuseumResolver } from "./museum-resolver.decorator";
import { StaffGuard } from "./staff.guard";
import { StoreService } from "./store.service";

@MuseumResolver()
export class PassesResolver {
  constructor(private readonly store: StoreService) {}

  @Mutation(() => Pass)
  reservePass(@Args("input") input: ReservePassInput): Pass {
    if (input.visitor.trim() === "") {
      throw new BadRequestException("Visitor is required");
    }
    return this.store.createPass(input.exhibitId, input.visitor);
  }

  @UseGuards(StaffGuard)
  @Mutation(() => Boolean)
  archiveExhibit(@Args("id", { type: () => ID }) _id: string): boolean {
    return true;
  }
}
