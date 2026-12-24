import type { Route } from "./+types/throwResponse";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  if (url.searchParams.get("gone") === "1") {
    throw new Response("gone", { status: 410 });
  }
  return Response.json({ ok: true });
}
