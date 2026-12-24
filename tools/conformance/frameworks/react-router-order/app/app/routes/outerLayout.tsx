import { Outlet } from "react-router";

import type { Route } from "./+types/outerLayout";

export async function loader({ request }: Route.LoaderArgs) {
  if (request.headers.get("x-token") !== "ok") {
    throw new Response("unauthorized", { status: 401 });
  }
  return null;
}

export default function OuterLayout() {
  return <Outlet />;
}
