import { loadItem } from "../helpers";

import type { Route } from "./+types/tryCatch";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  let code = 500;
  try {
    loadItem(url.searchParams.get("id"));
    code = 200;
  } catch {
    // keep 500
  }
  return Response.json({ code }, { status: code });
}
