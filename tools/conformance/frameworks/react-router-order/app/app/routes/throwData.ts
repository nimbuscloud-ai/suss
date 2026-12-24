import { data } from "react-router";

import type { Route } from "./+types/throwData";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  if (url.searchParams.get("tea") === "1") {
    throw data({ error: "teapot" }, { status: 418 });
  }
  return Response.json({ ok: true });
}
