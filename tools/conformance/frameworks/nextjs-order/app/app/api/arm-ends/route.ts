export async function GET(request: Request) {
  let code = 200;
  if (request.headers.get("x-allow") !== "1") {
    code = 403;
    return Response.json({ error: "denied" }, { status: code });
  }
  return Response.json({ ok: true }, { status: code });
}
