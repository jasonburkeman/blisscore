// Blisscore — Milestone 1 Worker
// Serves the React SPA via the ASSETS binding and exposes the chat API at /api/*.
// Cloudflare Access sits IN FRONT of this Worker and injects the authenticated
// user's email header; requests that reach /api without it are rejected.

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;          // wired now, used in later milestones
  UPLOADS: R2Bucket;       // wired now, used in later milestones
  ANTHROPIC_API_KEY: string; // set via: wrangler secret put ANTHROPIC_API_KEY
  MODEL: string;           // e.g. "claude-sonnet-4-6" (cheap lane for chat)
  DEV_NO_ACCESS?: string;  // local-only bypass for Cloudflare Access; set via .dev.vars, never in wrangler.jsonc
}

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      // Identity comes from Cloudflare Access. Access strips any client-supplied
      // copy of this header and sets it only after a successful login, so behind
      // Access it is trustworthy. Hardening note: later, verify the
      // Cf-Access-Jwt-Assertion JWT against your team's public keys.
      const email =
        request.headers.get("Cf-Access-Authenticated-User-Email") ??
        (env.DEV_NO_ACCESS === "1" ? "dev@localhost" : null);
      if (!email) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }

      if (url.pathname === "/api/me" && request.method === "GET") {
        return Response.json({ email });
      }
      if (url.pathname === "/api/chat" && request.method === "POST") {
        return handleChat(request, env);
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    }

    // Everything else: serve the SPA (not_found_handling=single-page-application
    // returns index.html for unknown client routes).
    return env.ASSETS.fetch(request);
  },
};

async function handleChat(request: Request, env: Env): Promise<Response> {
  let body: { messages?: Array<{ role: string; content: string }> };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const messages = body.messages ?? [];
  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json({ error: "messages required" }, { status: 400 });
  }

  const upstream = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: env.MODEL,
      max_tokens: 2048,
      stream: true,
      messages,
    }),
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    return Response.json(
      { error: "Upstream error", status: upstream.status, detail },
      { status: 502 },
    );
  }

  // Pipe Anthropic's SSE stream straight back to the browser.
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
