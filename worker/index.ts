interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    // Do not return the SPA HTML for API requests while the API runtime
    // is not yet configured for Cloudflare Workers.
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return Response.json(
        {
          error: "API_NOT_CONFIGURED",
          message:
            "Le frontend Nka Wari est déployé, mais le backend API n'est pas encore configuré sur Cloudflare Workers.",
        },
        {
          status: 503,
          headers: {
            "Cache-Control": "no-store",
          },
        }
      );
    }

    return env.ASSETS.fetch(request);
  },
};

export default worker;
