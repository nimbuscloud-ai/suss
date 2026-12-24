import { Outlet } from "react-router";

import type { Route } from "./+types/innerLayout";

export async function loader({ request }: Route.LoaderArgs) {
  if (request.headers.get("x-role") !== "admin") {
    throw new Response("forbidden", { status: 403 });
  }
  return null;
}

export default function InnerLayout() {
  return <Outlet />;
}
