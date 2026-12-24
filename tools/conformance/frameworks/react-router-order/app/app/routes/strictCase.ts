import type { Route } from "./+types/strictCase";

export async function loader({ params }: Route.LoaderArgs) {
  return Response.json({ id: params.id });
}
