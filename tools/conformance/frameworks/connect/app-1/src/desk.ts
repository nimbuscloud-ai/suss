import { TicketDeskService } from "./gen/museum_pb.js";

import type { ConnectRouter } from "@connectrpc/connect";

const checkDeskHandler = async (req: { wing: string }) => {
  if (req.wing === "west") {
    throw new Error("West wing turnstile offline");
  }

  return { open: true, wing: req.wing };
};

export function deskRoutes(router: ConnectRouter): void {
  router.rpc(
    TicketDeskService,
    TicketDeskService.methods.checkDesk,
    checkDeskHandler,
  );
}
