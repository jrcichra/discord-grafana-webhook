// Translates Grafana's legacy webhook alert into a Discord embed (for Grafana versions whose own Discord support is broken).
export interface Env {
  USERNAME: string;
  USERNAME_DEV: string;
  PASSWORD: string;
  WEBHOOK_URL: string;
  WEBHOOK_URL_DEV: string;
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Compare digests so neither the content nor the length of a guess is observable through timing.
async function safeEqual(a: string | undefined, b: string): Promise<boolean> {
  if (a === undefined) return false;
  const h = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = [await h(a), await h(b)];
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]; // fixed 32 bytes, no early exit
  return diff === 0;
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Basic ")) {
    return json({ error: "Basic Authorization header required" }, 400);
  }
  let decoded: string;
  try {
    decoded = atob(header.slice("Basic ".length));
  } catch {
    return json({ error: "Basic Authorization header required" }, 400);
  }
  // split on the first colon only, so passwords may contain ":"
  const colon = decoded.indexOf(":");
  const username = colon < 0 ? decoded : decoded.slice(0, colon);
  const password = colon < 0 ? "" : decoded.slice(colon + 1);

  const isDev = await safeEqual(env.USERNAME_DEV, username);
  const isProd = await safeEqual(env.USERNAME, username);
  const passwordOk = await safeEqual(env.PASSWORD, password);
  if (!((isDev || isProd) && passwordOk)) {
    return json({ error: "Unauthorized" }, 403);
  }
  const webhook = isDev ? env.WEBHOOK_URL_DEV : env.WEBHOOK_URL;

  let alert: { title?: string; ruleName?: string; message?: string; ruleUrl?: string };
  try {
    alert = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const discordResponse = await fetch(webhook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      embeds: [
        {
          title: alert.title ?? alert.ruleName,
          description: alert.message,
          // Grafana omits ruleUrl when it can't build one; Discord rejects an empty field, so leave the field out then
          ...(alert.ruleUrl ? { fields: [{ name: "url", value: alert.ruleUrl, inline: "true" }] } : {}),
        },
      ],
    }),
  });
  if (discordResponse.status !== 200) {
    // log the status only; alert contents stay out of the logs
    console.log(`discord answered ${discordResponse.status}`);
    return discordResponse;
  }
  return json({ message: "success" }, 200);
}

export default { fetch: (request: Request, env: Env) => handle(request, env) };
