import { GraphQLError } from "graphql";

import { type MuseumContext, requireStaff } from "./auth.js";
import { createPass } from "./store.js";

export const passMutations = {
  reservePass(
    _parent: unknown,
    args: { exhibitId: string; visitor: string },
    context: MuseumContext,
  ) {
    requireStaff(context);
    if (args.visitor.trim() === "") {
      throw new GraphQLError("Visitor is required");
    }
    return createPass(args.exhibitId, args.visitor);
  },
};
