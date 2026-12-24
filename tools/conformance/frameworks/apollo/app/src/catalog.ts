import { GraphQLError } from "graphql";

import { findExhibitAsync, listExhibits, readNote } from "./store.js";

export const catalogQueries = {
  exhibits: (_parent: unknown, args: { wing?: string | null }) => {
    return listExhibits(args.wing ?? null);
  },
  exhibit: (_parent: unknown, args: { id: string }) => {
    if (args.id === "") {
      throw new GraphQLError("Exhibit id is required");
    }
    return findExhibitAsync(args.id);
  },
  curatorNote: (_parent: unknown, args: { exhibitId: string }) => {
    const note = readNote(args.exhibitId);
    if (note !== undefined) {
      return note;
    }
  },
};
