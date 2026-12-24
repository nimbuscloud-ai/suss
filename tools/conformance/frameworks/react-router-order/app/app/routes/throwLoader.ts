import type { Route } from "./+types/throwLoader";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  if (url.searchParams.get("fail") === "1") {
    throw new Error("loader boom");
  }
  return Response.json({ ok: true });
}
