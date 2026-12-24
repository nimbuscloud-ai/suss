import { Outlet, redirect } from "react-router";

import type { Route } from "./+types/authLayout";

export async function loader({ request }: Route.LoaderArgs) {
  if (request.headers.get("x-token") !== "ok") {
    throw redirect("/login");
  }
  return null;
}

export default function AuthLayout() {
  return <Outlet />;
}
