import { Outlet, redirect } from "react-router";

import type { Route } from "./+types/membersLayout";

export async function loader({ request }: Route.LoaderArgs) {
  if (!request.headers.get("cookie")) {
    throw redirect("/login");
  }

  return null;
}

export default function MembersLayout() {
  return <Outlet />;
}
