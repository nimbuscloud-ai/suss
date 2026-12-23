import { data, redirect, useLoaderData } from "react-router";

import type { LoaderFunctionArgs } from "react-router";

const trails: Record<string, { name: string }> = {
  ridge: { name: "Ridge walk" },
};

export async function loader({ params }: LoaderFunctionArgs) {
  const { trail = "" } = params;
  if (trail === "old-ridge") {
    return redirect("/trails/ridge");
  }

  const found = trails[trail];
  if (!found) {
    throw data("No such trail", { status: 404 });
  }

  return found;
}

export default function Trail() {
  const trail = useLoaderData<typeof loader>();
  return <h1>{"name" in trail ? trail.name : ""}</h1>;
}
