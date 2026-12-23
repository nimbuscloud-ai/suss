import type { NextRequest } from "next/server";

export const config = { matcher: "/api/orders/:path*" };

export function proxy(request: NextRequest) {
  if (!request.headers.get("authorization")) {
    return Response.json({ message: "sign in first" }, { status: 401 });
  }
}
