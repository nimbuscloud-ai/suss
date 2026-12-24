import { type NextRequest, NextResponse } from "next/server";

export const config = {
  matcher: [
    "/api/mw-guarded/:path*",
    "/api/mw-scope/:path*",
    "/api/mw-pages-guarded",
    "/api/mw-rewrite/from",
    "/api/mw-redirect",
  ],
};

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/mw-guarded/")) {
    if (request.headers.get("x-token") !== "ok") {
      return Response.json({ error: "token required" }, { status: 401 });
    }
    return NextResponse.next();
  }

  if (pathname === "/api/mw-scope/guarded") {
    if (request.headers.get("x-role") !== "admin") {
      return Response.json({ error: "admin required" }, { status: 419 });
    }
    return NextResponse.next();
  }

  if (pathname === "/api/mw-pages-guarded") {
    if (request.headers.get("x-token") !== "ok") {
      return Response.json({ error: "token required" }, { status: 401 });
    }
    return NextResponse.next();
  }

  if (pathname === "/api/mw-rewrite/from") {
    return NextResponse.rewrite(new URL("/api/mw-rewrite/to", request.url));
  }

  if (pathname === "/api/mw-redirect") {
    return NextResponse.redirect(new URL("/api/open/item", request.url), 302);
  }

  return NextResponse.next();
}
