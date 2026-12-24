import type { Route } from "./+types/about";

export async function loader({ params }: Route.LoaderArgs) {
  return Response.json({ lang: params.lang ?? "en" });
}
