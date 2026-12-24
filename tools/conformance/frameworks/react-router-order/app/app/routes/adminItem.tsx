import { data } from "react-router";

import type { Route } from "./+types/adminItem";

export async function loader({ request }: Route.LoaderArgs) {
  if (request.headers.get("x-role") !== "admin") {
    throw data({ error: "forbidden" }, { status: 403 });
  }
  return { admin: true };
}

export default function AdminItem() {
  return <p>Admin</p>;
}
