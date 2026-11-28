import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { handle, type Env } from "../src/index";

const env: Env = { USERNAME: "grafana", USERNAME_DEV: "grafana-dev", PASSWORD: "p:w", WEBHOOK_URL: "https://discord.test/prod", WEBHOOK_URL_DEV: "https://discord.test/dev" };
const basic = (u: string, p: string) => `Basic ${btoa(`${u}:${p}`)}`;
const alert = { title: "CPU high", message: "secret-alert-body", ruleUrl: "https://grafana.test/rule/1" };
const req = (auth: string | null, body: unknown = alert, raw = false) =>
  new Request("https://w.test/", { method: "POST", headers: auth ? { Authorization: auth } : {}, body: raw ? (body as string) : JSON.stringify(body) });

let sent: { url: string; init: RequestInit }[];
let discord: () => Response;
const realFetch = globalThis.fetch;
const realLog = console.log;
let logged: string[];
beforeEach(() => {
  sent = [];
  logged = [];
  discord = () => new Response(null, { status: 204 });
  globalThis.fetch = (async (url: string, init: RequestInit) => { sent.push({ url, init }); return discord(); }) as typeof fetch;
  console.log = (...a: unknown[]) => { logged.push(a.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(" ")); };
});
afterEach(() => { globalThis.fetch = realFetch; console.log = realLog; });

test("no or non-Basic Authorization is a 400", async () => {
  for (const a of [null, "Bearer x", "basic abc"]) assert.equal((await handle(req(a), env)).status, 400, String(a));
  assert.equal((await handle(req("Basic !!!not-base64!!!"), env)).status, 400);
  assert.equal(sent.length, 0);
});

test("wrong credentials are a 403 and never reach Discord", async () => {
  for (const [u, p] of [["grafana", "wrong"], ["nobody", "p:w"], ["", ""], ["grafana", ""]]) {
    assert.equal((await handle(req(basic(u, p)), env)).status, 403, `${u}/${p}`);
  }
  assert.equal((await handle(req("Basic " + btoa("grafana")), env)).status, 403);
  assert.equal(sent.length, 0);
});

test("unset dev username can't be matched by an empty one", async () => {
  const noDev = { ...env, USERNAME_DEV: undefined as unknown as string };
  assert.equal((await handle(req(basic("", "p:w")), noDev)).status, 403);
});

test("prod user posts to the prod webhook, dev user to the dev one; password may contain a colon", async () => {
  await handle(req(basic("grafana", "p:w")), env);
  await handle(req(basic("grafana-dev", "p:w")), env);
  assert.deepEqual(sent.map((s) => s.url), ["https://discord.test/prod", "https://discord.test/dev"]);
});

test("embed shape is unchanged; ruleName is the title fallback", async () => {
  await handle(req(basic("grafana", "p:w")), env);
  assert.deepEqual(JSON.parse(sent[0].init.body as string), {
    embeds: [{ title: "CPU high", description: "secret-alert-body", fields: [{ name: "url", value: "https://grafana.test/rule/1", inline: "true" }] }],
  });
  await handle(req(basic("grafana", "p:w"), { ruleName: "Rule X", message: "m", ruleUrl: "u" }), env);
  assert.equal(JSON.parse(sent[1].init.body as string).embeds[0].title, "Rule X");
  assert.equal(sent[0].init.method, "POST");
  assert.deepEqual(sent[0].init.headers, { "content-type": "application/json" });
});

test("Discord's answer: 200 becomes {message: success}, anything else passes through as-is", async () => {
  discord = () => new Response("ok", { status: 200 });
  const ok = await handle(req(basic("grafana", "p:w")), env);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { message: "success" });
  discord = () => new Response(null, { status: 204 });
  assert.equal((await handle(req(basic("grafana", "p:w")), env)).status, 204);
  discord = () => new Response('{"message":"Invalid Form Body"}', { status: 400 });
  const bad = await handle(req(basic("grafana", "p:w")), env);
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /Invalid Form Body/);
});

test("invalid JSON from a valid user is a 400; an invalid user is checked first", async () => {
  assert.equal((await handle(req(basic("grafana", "p:w"), "{nope", true), env)).status, 400);
  assert.equal((await handle(req(basic("grafana", "bad"), "{nope", true), env)).status, 403);
});

test("alert contents are never logged", async () => {
  discord = () => new Response("x", { status: 500 });
  await handle(req(basic("grafana", "p:w")), env);
  assert.ok(logged.length > 0, "the Discord failure status is logged");
  assert.ok(!logged.join("\n").includes("secret-alert-body"));
  assert.ok(!logged.join("\n").includes("grafana.test"));
});

// Shapes taken from Grafana v7.1.0's own source (pkg/services/alerting/notifiers/webhook.go Notify):
// message is only set when the rule has one, ruleUrl only when Grafana can build it, imageUrl only with an image.
test("Grafana 7.1.0 alert payloads become the expected embeds", async () => {
  const alerting = {
    title: "[Alerting] Disk usage alert", ruleId: 1, ruleName: "Disk usage alert", state: "alerting",
    evalMatches: [{ value: 93.2, metric: "disk used %", tags: { mount: "/" } }], orgId: 1, dashboardId: 1, panelId: 2, tags: { host: "helios64" },
    ruleUrl: "http://localhost:3000/d/hZ7BuVbWz/test-dashboard?fullscreen&edit&tab=alert&panelId=2&orgId=1",
    imageUrl: "https://grafana.example/img.png", message: "Disk is almost full on the NAS",
  };
  await handle(req(basic("grafana", "p:w"), alerting), env);
  assert.deepEqual(JSON.parse(sent[0].init.body as string), {
    embeds: [{ title: "[Alerting] Disk usage alert", description: "Disk is almost full on the NAS", fields: [{ name: "url", value: alerting.ruleUrl, inline: "true" }] }],
  });
  // rule without a message: the key is absent, so there is no description
  const { message: _m, imageUrl: _i, ...noMessage } = { ...alerting, title: "[OK] Disk usage alert", state: "ok" };
  await handle(req(basic("grafana", "p:w"), noMessage), env);
  const ok = JSON.parse(sent[1].init.body as string).embeds[0];
  assert.equal(ok.title, "[OK] Disk usage alert");
  assert.ok(!("description" in ok));
});

test("no ruleUrl: the url field is left out instead of sending Discord an empty one", async () => {
  await handle(req(basic("grafana", "p:w"), { title: "t", message: "m" }), env);
  assert.deepEqual(JSON.parse(sent[0].init.body as string), { embeds: [{ title: "t", description: "m" }] });
});
