export async function loader() {
  let tier = "guest";
  tier = "member";
  if (tier === "guest") {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  return Response.json({ tier }, { status: 200 });
}
