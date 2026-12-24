import type { Route } from "./+types/ifStatus";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  let code = 200;
  if (url.searchParams.get("alt") === "1") {
    code = 202;
  }
  return Response.json({ code }, { status: code });
}
