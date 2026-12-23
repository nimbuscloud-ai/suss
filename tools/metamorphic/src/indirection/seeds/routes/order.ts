/** What a file has to define first for the calls after it, in most frameworks. */
export const ROUTE_ORDER = [
  "app",
  "router",
  "middleware",
  "handler",
  "failed",
] as const;
