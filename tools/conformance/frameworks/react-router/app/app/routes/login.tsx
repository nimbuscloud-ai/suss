import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/login";

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  if (!form.get("email")) {
    return data({ error: "Give an email address" }, { status: 400 });
  }

  return redirect("/account");
}

export default function Login() {
  return (
    <Form method="post">
      <input name="email" />
    </Form>
  );
}
