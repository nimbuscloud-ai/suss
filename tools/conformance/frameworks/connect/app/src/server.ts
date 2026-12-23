import http from "node:http";

import { connectNodeAdapter } from "@connectrpc/connect-node";

import connectRoutes from "./connect.js";
import { deskRoutes } from "./desk.js";
import { requireStaffInterceptor } from "./helpers.js";

const handleExhibits = connectNodeAdapter({
  routes: connectRoutes,
});

const handleDesk = connectNodeAdapter({
  routes: deskRoutes,
  requestPathPrefix: "/rpc",
  interceptors: [requireStaffInterceptor],
});

const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/rpc/")) {
    handleDesk(req, res);
    return;
  }

  handleExhibits(req, res);
});

server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1");
