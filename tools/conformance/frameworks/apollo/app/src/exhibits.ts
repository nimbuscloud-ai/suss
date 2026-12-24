import { GraphQLError } from "graphql";

import { type ExhibitRecord, findCurator } from "./store.js";

export const exhibitResolvers = {
  curator: (parent: ExhibitRecord) => {
    if (parent.curatorId === null) {
      return null;
    }
    return findCurator(parent.curatorId);
  },
  gallery: (parent: ExhibitRecord, args: { floor?: number | null }) => {
    if (parent.closed) {
      throw new GraphQLError("Gallery closed for restoration");
    }
    const floor = args.floor ?? 1;
    return `Floor ${floor}: ${parent.wing}`;
  },
};
