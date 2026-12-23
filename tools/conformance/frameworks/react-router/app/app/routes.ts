import {
  index,
  layout,
  prefix,
  type RouteConfig,
  route,
} from "@react-router/dev/routes";

export default [
  index("./routes/home.tsx"),
  route("recipes/:recipe", "./routes/recipe.tsx"),
  route("login", "./routes/login.tsx"),
  layout("./routes/membersLayout.tsx", [
    route("account", "./routes/account.tsx"),
  ]),
  ...prefix("api", [
    route("recipes", "./routes/recipesApi.ts"),
    route("recipes/:recipe", "./routes/recipeApi.ts"),
  ]),
] satisfies RouteConfig;
