import type { Route } from "./+types/overwriteBothArms";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  let code = 500;
  if (url.searchParams.get("mode") === "new") {
    code = 201;
  } else {
    code = 200;
  }
  return Response.json({ code }, { status: code });
}
