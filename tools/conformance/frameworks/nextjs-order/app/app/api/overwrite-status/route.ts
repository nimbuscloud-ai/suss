export async function GET() {
  let code = 400;
  code = 201;
  return Response.json({ code }, { status: code });
}
