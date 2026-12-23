/** What the page editor reads from the site, pages included. */

export async function previewHome() {
  const response = await fetch("/");
  return response.text();
}

export async function previewRecipe(slug: string) {
  const response = await fetch(`/recipes/${slug}`);
  if (response.status === 404) {
    return null;
  }

  return response.text();
}

export async function previewLogin() {
  const response = await fetch("/login");
  return response.text();
}

export async function logIn(form: FormData) {
  const response = await fetch("/login", { method: "POST", body: form });
  if (response.status === 400) {
    throw new Error("Give an email address");
  }

  return response.url;
}

export async function previewAccount() {
  const response = await fetch("/account");
  return response.redirected ? null : response.text();
}

export async function loadRecipes() {
  const response = await fetch("/api/recipes");
  const body = await response.json();
  return body.recipes;
}

export async function addRecipe(title: string) {
  const response = await fetch("/api/recipes", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  const body = await response.json();
  if (response.status === 422) {
    throw new Error(body.error);
  }

  return body.title;
}

export async function loadRecipe(slug: string) {
  const response = await fetch(`/api/recipes/${slug}`);
  if (response.status === 404) {
    return null;
  }

  const recipe = await response.json();
  return recipe.title;
}
