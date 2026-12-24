import type { Route } from "./+types/itemsApi";

export async function loader() {
  return Response.json({ items: ["1"] });
}

export async function action({ request }: Route.ActionArgs) {
  const body = (await request.json()) as { title?: string };
  if (!body.title) {
    return Response.json({ error: "title required" }, { status: 422 });
  }
  return Response.json({ title: body.title }, { status: 201 });
}
