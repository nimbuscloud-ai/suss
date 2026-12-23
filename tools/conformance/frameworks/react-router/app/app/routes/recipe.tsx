import { data } from "react-router";

import { findRecipe } from "../recipes";

import type { Route } from "./+types/recipe";

export async function loader({ params }: Route.LoaderArgs) {
  const recipe = await findRecipe(params.recipe);
  if (!recipe) {
    throw data("No such recipe", { status: 404 });
  }

  return { title: recipe.title };
}

export default function Recipe({ loaderData }: Route.ComponentProps) {
  return <h1>{loaderData.title}</h1>;
}
