import { findRecipe } from "../recipes";

import type { Route } from "./+types/recipeApi";

export async function loader({ params }: Route.LoaderArgs) {
  const recipe = await findRecipe(params.recipe);
  if (!recipe) {
    throw new Response("No such recipe", { status: 404 });
  }

  return Response.json(recipe);
}
