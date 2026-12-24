import type { Route } from "./+types/docsSplat";

export async function loader({ params }: Route.LoaderArgs) {
  return Response.json({ source: "splat", splat: params["*"] });
}
