interface Context {
  params: Promise<{ parts?: string[] }>;
}

export async function GET(_request: Request, { params }: Context) {
  const { parts } = await params;
  return Response.json({ source: "optional-catch-all", parts: parts ?? [] });
}
