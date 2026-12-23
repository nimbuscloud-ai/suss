import { data, redirect } from "react-router";

import type { ActionFunctionArgs } from "react-router";

export async function joinWalk({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  if (!form.get("name")) {
    return data({ error: "Give a name" }, { status: 400 });
  }

  return redirect("/trails");
}
