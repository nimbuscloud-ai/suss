export interface Env {
  API_TOKEN: string;
}

const links: Record<string, string> = {
  menu: "https://example.com/menu",
};

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return new Response("Short links");
    }

    if (url.pathname === "/api/links" && request.method === "POST") {
      if (request.headers.get("authorization") !== env.API_TOKEN) {
        return new Response("Unauthorized", { status: 401 });
      }

      const body = await request.json<{ target?: string }>();
      if (!body.target) {
        return Response.json({ error: "Give a target" }, { status: 400 });
      }

      return Response.json({ slug: "new" }, { status: 201 });
    }

    if (url.pathname.startsWith("/go/")) {
      const target = links[url.pathname.slice("/go/".length)];
      return target
        ? Response.redirect(target, 302)
        : new Response("No such link", { status: 404 });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
