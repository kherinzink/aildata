// Cloudflare Pages Function: Same-Origin /api/* Reverse Proxy to the Aildata Worker
// Requires a Service Binding named `API_WORKER` pointing to the `aildata` Worker.
// The binding is declared in code by scripts/deploy_pages.sh (always deploy Pages through it).

interface PagesEnv {
  API_WORKER?: {
    fetch: (request: Request) => Promise<Response>;
  };
}

export async function onRequest(context: { request: Request; env: PagesEnv }): Promise<Response> {
  const { request, env } = context;

  if (!env.API_WORKER) {
    return new Response(
      JSON.stringify({
        error: 'API proxy misconfigured: bind Service Binding API_WORKER -> aildata on the Pages project.'
      }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        }
      }
    );
  }

  // Forward the exact request (preserving /api/* path, cookies, CF-Connecting-IP, and redirects)
  return env.API_WORKER.fetch(request);
}
