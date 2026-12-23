const recipes = [{ slug: "leek-soup", title: "Leek soup" }];

export async function listRecipes() {
  return recipes;
}

export async function findRecipe(slug: string) {
  return recipes.find((recipe) => recipe.slug === slug);
}
