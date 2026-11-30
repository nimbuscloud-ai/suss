import { ConflictException, NotFoundException } from "@nestjs/common";

const ORCHARDS: Record<string, { count: number }> = {};

export class OrchardService {
  find(id: string) {
    const orchard = ORCHARDS[id];
    if (orchard === undefined) {
      throw new NotFoundException("no orchard");
    }
    return orchard;
  }

  prune(id: string) {
    const orchard = this.find(id);
    if (orchard.count > 32) {
      throw new ConflictException("too many");
    }
    return { pruned: id };
  }
}
