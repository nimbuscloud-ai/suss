import { exhibitHandlers } from "./exhibits.js";
import { ExhibitService } from "./gen/museum_pb.js";

import type { ConnectRouter } from "@connectrpc/connect";

export default (router: ConnectRouter) => {
  router.service(ExhibitService, exhibitHandlers);
};
