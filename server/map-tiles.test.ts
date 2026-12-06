import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { registerMapTileRoutes } from "./map-tiles";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const auth = { "x-clerk-user-id": "u1" };

type Call = { url: string; init: any };

// Always close every test server, even when an assertion throws, so a failure cannot hang the runner.
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
});

async function harness(opts: { respond?: (url: string) => Promise<Response> | Response; now?: () => number } = {}) {
  const calls: Call[] = [];
  const fakeFetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return opts.respond ? opts.respond(String(url)) : new Response(PNG, { status: 200 });
  }) as typeof fetch;
  const app = express();
  let arrived = 0;
  app.use((_req, _res, next) => { arrived++; next(); });
  registerMapTileRoutes(app, { fetch: fakeFetch, now: opts.now });
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Wait (bounded) until n requests reached the route, instead of a fixed sleep that races under load.
  const arrivals = async (n: number) => {
    for (let i = 0; i < 200 && arrived < n; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(arrived, n, "requests did not reach the route in time");
  };
  return { calls, base, arrivals, close: () => { server.closeAllConnections(); server.close(); } };
}

test("401 without the auth header, no upstream fetch", async () => {
  const h = await harness();
  const r = await fetch(`${h.base}/api/map-tiles/abc/1/1.png`);
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { error: "Unauthorized" });
  assert.equal(h.calls.length, 0);
  h.close();
});

test("400 for invalid coordinates, no upstream fetch", async () => {
  const h = await harness();
  for (const p of ["19/0/0", "2/4/0", "2/0/4", "1.5/0/0", "01/0/0", "1e1/0/0", "-1/0/0", "1/+1/0", "1/0x1/0"]) {
    const r = await fetch(`${h.base}/api/map-tiles/${p}.png`, { headers: auth });
    assert.equal(r.status, 400, p);
  }
  assert.equal(h.calls.length, 0);
  h.close();
});

test("200 with headers; exact URL and only User-Agent forwarded", async () => {
  const h = await harness();
  const r = await fetch(`${h.base}/api/map-tiles/3/2/5.png`, {
    headers: { ...auth, cookie: "a=b", authorization: "Bearer x", referer: "http://x", "x-clerk-session": "s" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/png");
  assert.equal(r.headers.get("cache-control"), "private, max-age=604800");
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(PNG));
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "https://tile.openstreetmap.org/3/2/5.png");
  assert.deepEqual(h.calls[0].init.headers, { "User-Agent": "FamilyFrame/1.0 (household wall display; tile proxy)" });
  assert.ok(h.calls[0].init.signal instanceof AbortSignal);
  h.close();
});

test("cache hit avoids a second fetch; TTL expiry refetches", async () => {
  let t = 1_000;
  const h = await harness({ now: () => t });
  await fetch(`${h.base}/api/map-tiles/1/0/0.png`, { headers: auth });
  await fetch(`${h.base}/api/map-tiles/1/0/0.png`, { headers: auth });
  assert.equal(h.calls.length, 1);
  t += 7 * 24 * 3600 * 1000;
  const r = await fetch(`${h.base}/api/map-tiles/1/0/0.png`, { headers: auth });
  assert.equal(r.status, 200);
  assert.equal(h.calls.length, 2);
  h.close();
});

test("LRU eviction at 501 tiles", async () => {
  const h = await harness();
  const get = (x: number) => fetch(`${h.base}/api/map-tiles/10/${x}/0.png`, { headers: auth }).then((r) => r.arrayBuffer());
  for (let x = 0; x < 500; x++) await get(x);
  await get(0); // touch 0 so 1 becomes oldest
  assert.equal(h.calls.length, 500);
  await get(500); // evicts 1
  await get(0);
  assert.equal(h.calls.length, 501);
  await get(1);
  assert.equal(h.calls.length, 502);
  h.close();
});

test("concurrent requests share one fetch", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const h = await harness({ respond: async () => (await gate, new Response(PNG, { status: 200 })) });
  const ps = [1, 2, 3].map(() => fetch(`${h.base}/api/map-tiles/2/1/1.png`, { headers: auth }));
  await h.arrivals(3);
  release();
  const rs = await Promise.all(ps);
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
  assert.equal(h.calls.length, 1);
  h.close();
});

test("concurrent waiters on a failing fetch all get 502; later request refetches", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let fail = true;
  const h = await harness({
    respond: async () => {
      if (fail) { await gate; return new Response("no", { status: 500 }); }
      return new Response(PNG, { status: 200 });
    },
  });
  const ps = [1, 2, 3].map(() => fetch(`${h.base}/api/map-tiles/2/1/2.png`, { headers: auth }));
  await h.arrivals(3);
  release();
  const rs = await Promise.all(ps);
  assert.deepEqual(rs.map((r) => r.status), [502, 502, 502]);
  for (const r of rs) assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(h.calls.length, 1);
  fail = false;
  const r = await fetch(`${h.base}/api/map-tiles/2/1/2.png`, { headers: auth });
  assert.equal(r.status, 200);
  assert.equal(h.calls.length, 2);
  h.close();
});

test("non-PNG, oversized body, network error give 502 no-store and are not cached", async () => {
  let mode = "html";
  const h = await harness({
    respond: () => {
      if (mode === "html") return new Response("<html>", { status: 200 });
      if (mode === "big") return new Response(Buffer.concat([PNG, Buffer.alloc(512 * 1024)]), { status: 200 });
      throw new Error("net");
    },
  });
  for (const m of ["html", "big", "err"]) {
    mode = m;
    const r = await fetch(`${h.base}/api/map-tiles/0/0/0.png`, { headers: auth });
    assert.equal(r.status, 502, m);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
  assert.equal(h.calls.length, 3);
  h.close();
});
