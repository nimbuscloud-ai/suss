/**
 * Only for recording the responses. The routers run in a browser, so
 * this gives them the parts of one they need to be created, and sends
 * each request to React Router's own static handler for their routes.
 */

import { createServer } from "node:http";

import { createStaticHandler } from "react-router";

import type { RouteObject } from "react-router";

const noop = () => {};
const page = {
  document: { createElement: () => ({}) },
  history: { state: null, replaceState: noop, pushState: noop },
  location: new URL("http://park.example/"),
  addEventListener: noop,
  removeEventListener: noop,
};
Object.assign(globalThis, {
  window: page,
  document: { ...page.document, defaultView: page },
});

const { router } = await import("./src/router");
const { rangersRouter } = await import("./src/rangers");

/** The parts of a route that decide its path and its status. */
function asWritten(route: RouteObject): RouteObject {
  const { path, loader, action, children } = route;
  return route.index
    ? { index: true, path, loader, action }
    : { path, loader, action, children: children?.map(asWritten) };
}

const site = createStaticHandler(router.routes.map(asWritten));
const rangers = createStaticHandler(rangersRouter.routes.map(asWritten));

createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const url = request.url ?? "/";
  const { query } = url.startsWith("/rangers") ? rangers : site;
  const result = await query(
    new Request(new URL(url, "http://park.example"), {
      method: request.method,
      headers: request.headers as Record<string, string>,
      ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
    }),
  );
  response.statusCode =
    result instanceof Response ? result.status : result.statusCode;
  response.end();
}).listen(Number(process.env.PORT));
