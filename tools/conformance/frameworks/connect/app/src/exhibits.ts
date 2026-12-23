import { Code, ConnectError } from "@connectrpc/connect";

import { findExhibit, listCatalog, requireCurator } from "./helpers.js";

import type { HandlerContext } from "@connectrpc/connect";

export const exhibitHandlers = {
  async getExhibit(req: { id: string }) {
    return findExhibit(req.id);
  },

  async listExhibits(req: { wing: string }) {
    return { exhibits: listCatalog(req.wing) };
  },

  async reservePass(
    req: { exhibitId: string; visitors: number },
    context: HandlerContext,
  ) {
    requireCurator(context.requestHeader);
    if (req.visitors < 1) {
      throw new ConnectError(
        "Visitors count must be at least one",
        Code.InvalidArgument,
      );
    }

    if (req.exhibitId === "closed") {
      throw new ConnectError(
        "Pass window for that exhibit is closed",
        Code.AlreadyExists,
      );
    }

    return { passId: "p1", visitors: req.visitors };
  },
};
