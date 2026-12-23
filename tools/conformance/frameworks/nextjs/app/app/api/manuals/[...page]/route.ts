interface Context {
  params: Promise<{ page: string[] }>;
}

export async function GET(_request: Request, { params }: Context) {
  const { page } = await params;
  return Response.json({ page });
}
