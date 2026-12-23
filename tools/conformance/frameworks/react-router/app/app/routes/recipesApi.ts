import { listRecipes } from "../recipes";

import type { Route } from "./+types/recipesApi";

export async function loader() {
  return Response.json({ recipes: await listRecipes() });
}

export async function action({ request }: Route.ActionArgs) {
  const { title } = await request.json();
  if (!title) {
    return Response.json({ error: "Give a title" }, { status: 422 });
  }

  return Response.json({ title }, { status: 201 });
}
