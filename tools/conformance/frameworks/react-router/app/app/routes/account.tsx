import type { Route } from "./+types/account";

export async function loader() {
  return { name: "Ada" };
}

export default function Account({ loaderData }: Route.ComponentProps) {
  return <h1>{loaderData.name}</h1>;
}
