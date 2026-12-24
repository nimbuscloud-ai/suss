export async function GET(request: Request) {
  const url = new URL(request.url);
  let code: number | undefined =
    url.searchParams.get("created") === "1" ? 201 : undefined;
  code = code || 200;
  return Response.json({ code }, { status: code });
}
