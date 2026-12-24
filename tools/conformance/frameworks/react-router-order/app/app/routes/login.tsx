import { data, redirect } from "react-router";

import type { Route } from "./+types/login";

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  if (!form.get("email")) {
    return data({ error: "email required" }, { status: 400 });
  }
  return redirect("/protected/item");
}

export default function Login() {
  return <h1>Login</h1>;
}
