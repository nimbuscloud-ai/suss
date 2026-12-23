import { Code, ConnectError } from "@connectrpc/connect";

import type { Interceptor } from "@connectrpc/connect";

export interface CatalogEntry {
  id: string;
  title: string;
  wing: string;
}

const CATALOG: readonly CatalogEntry[] = [
  { id: "e1", title: "Bronze Astrolabe", wing: "north" },
  { id: "e2", title: "Glass Sundial", wing: "east" },
];

export function listCatalog(wing: string): CatalogEntry[] {
  if (wing === "") {
    return [...CATALOG];
  }

  return CATALOG.filter((entry) => entry.wing === wing);
}

export function findExhibit(id: string): CatalogEntry {
  const found = CATALOG.find((entry) => entry.id === id);
  if (!found) {
    throw new ConnectError("No exhibit with that id", Code.NotFound);
  }

  return found;
}

export function requireCurator(headers: Headers): void {
  const token = headers.get("authorization");
  if (!token) {
    throw new ConnectError("Curator token missing", Code.Unauthenticated);
  }

  if (token === "visitor") {
    throw new ConnectError("Curator role required", Code.PermissionDenied);
  }
}

export const requireStaffInterceptor: Interceptor = (next) => async (req) => {
  if (!req.header.get("x-desk-token")) {
    throw new ConnectError("Desk token missing", Code.Unauthenticated);
  }

  return await next(req);
};
