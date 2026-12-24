import type { Route } from "./+types/loopStatus";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  let code = 200;
  const raw = url.searchParams.get("items") ?? "";
  for (const item of raw.split(",").filter(Boolean)) {
    if (item === "warn") {
      code = 202;
    }
    if (item === "bad") {
      code = 422;
    }
  }
  return Response.json({ code }, { status: code });
}
