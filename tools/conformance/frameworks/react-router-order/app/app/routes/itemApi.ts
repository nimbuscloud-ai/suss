import type { Route } from "./+types/itemApi";

export async function loader({ params }: Route.LoaderArgs) {
  if (params.id === "missing") {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  return Response.json({ id: params.id });
}
