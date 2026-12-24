import type { Route } from "./+types/armEnds";

export async function loader({ request }: Route.LoaderArgs) {
  let code = 200;
  if (request.headers.get("x-allow") !== "1") {
    code = 403;
    return Response.json({ error: "denied" }, { status: code });
  }
  return Response.json({ ok: true }, { status: code });
}
