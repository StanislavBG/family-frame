import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHaikuRunner, HAIKU_MODEL, REPO_ROOT, SM_AGENT, type HaikuSpawn } from "./haiku";
import { createSmClient, readAdminApi, type SmReply, type SmTransport, type SmRequest } from "./sm-tasks";
import { createSmTaskSpool, SPOOL_MAX_RECORDS, type ImportRecord } from "./sm-task-spool";

const SECRET = "tok-very-secret-123";
const schema = { type: "object", properties: { a: { type: "number" } } };

function fakeSm(replies: Array<SmReply | ((path: string, body: any) => SmReply)>) {
  const calls: Array<{ path: string; body: any; timeoutMs: number }> = [];
  const sm: SmTransport = {
    post: async (path, body, timeoutMs) => {
      calls.push({ path, body, timeoutMs });
      if (path === "/admin/tasks/import") return { kind: "reply", status: 200, body: { ok: true, imported: (body as any).records.length, alreadyImported: 0, rejected: [] } };
      const r = replies.shift();
      if (!r) throw new Error("no more replies");
      return typeof r === "function" ? r(path, body) : r;
    },
  };
  return { sm, calls };
}

const okReply = (envelope: unknown, costUsd = 0.01): SmReply => ({ kind: "reply", status: 200, body: { ok: true, status: "ok", envelope, costUsd } });

let spawns = 0;
const spawnOk: HaikuSpawn = () => {
  spawns += 1;
  const listeners: Record<string, (x: any) => void> = {};
  const child = {
    stdin: { write() {}, end() { setImmediate(() => { listeners.data?.(JSON.stringify({ structured_output: { a: 7 }, total_cost_usd: 0.02, usage: { input_tokens: 5, output_tokens: 2 } })); listeners.close?.(0); }); } },
    stdout: { on(_e: string, cb: any) { listeners.data = cb; } },
    stderr: { on() {} },
    on(e: string, cb: any) { listeners[e] = cb; },
    kill() {},
  };
  return child as any;
};

function tmpSpool() {
  const dir = mkdtempSync(join(tmpdir(), "ff-spool-"));
  return { path: join(dir, "spool.jsonl") };
}

function runner(sm: SmTransport, extra: Record<string, unknown> = {}) {
  const sp = tmpSpool();
  const logs: string[] = [];
  const r = createHaikuRunner({ pipeline: "events", runId: "run-1", sm, spool: createSmTaskSpool(sp.path), spawn: spawnOk, maxSessions: 5, cwd: "/tmp/scratch", log: (l) => logs.push(l), ...extra });
  return { r, spoolPath: sp.path, logs };
}

test("body shape: agent, cwd, runtime, caller, schema appended to prompt", async () => {
  const { sm, calls } = fakeSm([okReply({ structured_output: { a: 1 } })]);
  const { r } = runner(sm, { timeoutMs: 100500 });
  const res = await r.run({ step: "explain", prompt: "explain these", jsonSchema: schema, tools: [] });
  assert.deepEqual(res, { ok: true, data: { a: 1 }, costUsd: 0.01 });
  const { path, body, timeoutMs } = calls[0];
  assert.equal(path, "/admin/tasks");
  assert.equal(body.agent, SM_AGENT);
  assert.equal(SM_AGENT, "family-frame-haiku-4-5-20251001-high");
  assert.equal(body.cwd, REPO_ROOT);
  assert.ok(existsSync(join(REPO_ROOT, "package.json")));
  assert.equal(body.timeoutSec, 101);
  assert.equal(body.slotWaitSec, 600);
  assert.equal(body.priority, "batch");
  assert.equal(timeoutMs, (600 + 101 + 60) * 1000);
  assert.deepEqual(body.caller, { pipeline: "events", step: "explain", runId: "run-1", attempt: 0 });
  assert.deepEqual(body.runtime, { outputFormat: "json", cwd: "/tmp/scratch", tools: [], allowedTools: [], disableAutoMemory: true });
  assert.ok(body.prompt.startsWith("explain these"));
  assert.ok(body.prompt.includes(JSON.stringify(schema)));
  assert.equal(body.runtime.jsonSchema, undefined);
});

test("a per-Task runId overrides the runner's runId in caller", async () => {
  const { sm, calls } = fakeSm([okReply({ structured_output: {} }), okReply({ structured_output: {} })]);
  const { r } = runner(sm);
  await r.run({ step: "search", prompt: "p", jsonSchema: schema, runId: "watch-p-h1" });
  await r.run({ step: "search", prompt: "p", jsonSchema: schema });
  assert.equal(calls[0].body.caller.runId, "watch-p-h1");
  assert.equal(calls[1].body.caller.runId, "run-1");
});

test("default tools are web tools for search", async () => {
  const { sm, calls } = fakeSm([okReply({ structured_output: {} })]);
  await runner(sm).r.run({ step: "search", prompt: "p", jsonSchema: schema });
  assert.deepEqual(calls[0].body.runtime.tools, ["WebSearch", "WebFetch"]);
  assert.deepEqual(calls[0].body.runtime.allowedTools, ["WebSearch", "WebFetch"]);
});

test("result text fallback with fences, and permission denials fail", async () => {
  const { sm } = fakeSm([okReply({ result: "```json\n{\"a\":2}\n```" }), okReply({ structured_output: {}, permission_denials: [{ tool_name: "Bash" }] })]);
  const { r } = runner(sm);
  assert.deepEqual(await r.run({ step: "check", prompt: "p", jsonSchema: schema }), { ok: true, data: { a: 2 }, costUsd: 0.01 });
  const bad = await r.run({ step: "check", prompt: "p", jsonSchema: schema });
  assert.equal(bad.ok === false && bad.reason, "failed");
});

const statusCases: Array<[string, string, boolean]> = [
  ["timeout", "timeout", false],
  ["error", "failed", false],
  ["spawn_failed", "failed", false],
  ["caller_gone", "failed", false],
  ["rate_limited", "rate-limited", true],
];
for (const [status, reason, stops] of statusCases) {
  test(`200 status ${status} -> ${reason}${stops ? " and stops" : ""}`, async () => {
    spawns = 0;
    const { sm, calls } = fakeSm([{ kind: "reply", status: 200, body: { ok: true, status, envelope: null } }, okReply({ structured_output: {} })]);
    const { r } = runner(sm);
    const res = await r.run({ step: "verify", prompt: "p", jsonSchema: schema });
    assert.equal(res.ok === false && res.reason, reason);
    const next = await r.run({ step: "verify", prompt: "p", jsonSchema: schema });
    assert.equal(next.ok, !stops);
    assert.equal(calls.filter((c) => c.path === "/admin/tasks").length, stops ? 1 : 2);
    assert.equal(spawns, 0);
  });
}

const httpCases: Array<[number, Record<string, unknown>, string, boolean]> = [
  [429, { ok: false, error: "usage_held" }, "budget-exhausted", true],
  [429, { ok: false, error: "too_many_waiting" }, "budget-exhausted", true],
  [503, { ok: false, error: "slot_timeout" }, "budget-exhausted", true],
  [403, { ok: false, error: "tasks_disabled", hint: "Turn on 'Scripts may run Tasks' for this project" }, "failed", true],
  [404, { ok: false, error: "unknown_agent" }, "failed", false],
  [503, { ok: false, error: "usage_hold_error" }, "failed", false],
  [500, { ok: false, error: "slot_error" }, "failed", false],
];
for (const [status, body, reason, stops] of httpCases) {
  test(`HTTP ${status} ${body.error} -> ${reason}, never spawns claude`, async () => {
    spawns = 0;
    const { sm, calls } = fakeSm([{ kind: "reply", status, body }, okReply({ structured_output: {} })]);
    const { r, spoolPath } = runner(sm);
    const res = await r.run({ step: "trips", prompt: "p", jsonSchema: schema });
    assert.equal(res.ok === false && res.reason, reason);
    if (status === 403) assert.match(res.ok === false ? res.detail : "", /Scripts may run Tasks/);
    const next = await r.run({ step: "trips", prompt: "p", jsonSchema: schema });
    assert.equal(next.ok, !stops);
    if (stops) assert.equal(r.usage().refused, 1);
    assert.equal(calls.filter((c) => c.path === "/admin/tasks").length, stops ? 1 : 2);
    assert.equal(spawns, 0);
    assert.equal(existsSync(spoolPath), false);
  });
}

test("unreachable: spawns pinned argv, spools a record; next success flushes it", async () => {
  spawns = 0;
  let argv: string[] = [];
  const spawn: HaikuSpawn = (c, a, o) => { argv = a; return spawnOk(c, a, o); };
  const { sm, calls } = fakeSm([{ kind: "unreachable", detail: "ECONNREFUSED" }, okReply({ structured_output: { a: 3 } })]);
  const { r, spoolPath, logs } = runner(sm, { spawn, pipeline: "inbox" });
  const res = await r.run({ step: "organize", prompt: "p", jsonSchema: schema, tools: [] });
  assert.deepEqual(res, { ok: true, data: { a: 7 }, costUsd: 0.02 });
  assert.equal(spawns, 1);
  assert.equal(argv[argv.indexOf("--model") + 1], HAIKU_MODEL);
  assert.equal(argv[argv.indexOf("--effort") + 1], "high");
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "dontAsk");
  const lines = readFileSync(spoolPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].status, "ok");
  assert.equal(lines[0].model, HAIKU_MODEL);
  assert.equal(lines[0].effort, "high");
  assert.deepEqual(lines[0].caller, { pipeline: "inbox", step: "organize", runId: "run-1", attempt: 0 });
  assert.equal(lines[0].costUsd, 0.02);
  assert.ok(logs.some((l) => l.includes("unreachable")));

  await r.run({ step: "organize", prompt: "p", jsonSchema: schema, tools: [] });
  const imports = calls.filter((c) => c.path === "/admin/tasks/import");
  assert.equal(imports.length, 1);
  assert.equal(imports[0].body.cwd, REPO_ROOT);
  assert.equal(imports[0].body.records[0].importId, lines[0].importId);
  assert.equal(readFileSync(spoolPath, "utf8"), "");
});

test("spool: bounded to 500 records and 7 days; flush batches of <=100; errors logged not thrown", async () => {
  const { path } = tmpSpool();
  const now = Date.parse("2026-12-05T00:00:00Z");
  const old = { importId: "old", model: "m", missionId: "x", startedAt: new Date(now - 8 * 86400000).toISOString(), durationMs: 1, status: "ok" };
  writeFileSync(path, JSON.stringify(old) + "\n");
  const spool = createSmTaskSpool(path, () => now);
  for (let i = 0; i < 520; i++) spool.append({ importId: `r${i}`, model: "m", missionId: "x", startedAt: new Date(now).toISOString(), durationMs: 1, status: "ok" });
  const kept = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as ImportRecord);
  assert.ok(kept.length <= SPOOL_MAX_RECORDS + 1);
  const batches: number[] = [];
  let n = 0;
  const sm: SmTransport = { post: async (_p, b: any) => {
    batches.push(b.records.length);
    n += 1;
    if (n === 3) return { kind: "reply", status: 500, body: { ok: false, error: "import_failed" } };
    return { kind: "reply", status: 200, body: { ok: true, rejected: [] } };
  } };
  const logs: string[] = [];
  await spool.flush(sm, "/repo", (l) => logs.push(l));
  assert.ok(batches.every((b) => b <= 100));
  assert.equal(batches[0], 100);
  assert.ok(!batches.length || !JSON.stringify(batches).includes("old"));
  assert.ok(logs.some((l) => l.includes("import stopped")));
  const left = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l) as ImportRecord);
  assert.equal(left.length, 300);
  assert.ok(left.every((r) => r.importId !== "old"));
  const throwing: SmTransport = { post: async () => { throw new Error("boom"); } };
  await spool.flush(throwing, "/repo", (l) => logs.push(l));
  assert.ok(logs.some((l) => l.includes("boom")));
});

test("client: missing admin-api.json is unreachable; connection error re-reads once", async () => {
  const missing = createSmClient({ adminApiPath: "/nope/admin-api.json", readFile: () => { throw new Error("ENOENT"); } });
  assert.equal((await missing.post("/admin/tasks", {}, 1000)).kind, "unreachable");

  let file = JSON.stringify({ port: 1111, token: SECRET });
  let reads = 0;
  const seen: number[] = [];
  const request: SmRequest = async (api) => {
    seen.push(api.port);
    return api.port === 1111 ? { kind: "unreachable", detail: "ECONNREFUSED" } : { kind: "reply", status: 200, body: { ok: true } };
  };
  const c = createSmClient({ adminApiPath: "x", readFile: () => { reads += 1; const f = file; file = JSON.stringify({ port: 2222, token: "new" }); return f; }, request });
  const r = await c.post("/admin/tasks", {}, 1000);
  assert.equal(r.kind, "reply");
  assert.deepEqual(seen, [1111, 2222]);
  assert.equal(reads, 2);

  const dead: SmRequest = async () => ({ kind: "unreachable", detail: "ECONNREFUSED" });
  const c2 = createSmClient({ adminApiPath: "x", readFile: () => JSON.stringify({ port: 1, token: SECRET }), request: dead });
  const r2 = await c2.post("/admin/tasks", {}, 1000);
  assert.equal(r2.kind, "unreachable");
  assert.ok(!JSON.stringify(r2).includes(SECRET));
  assert.equal(readAdminApi("x", () => "{bad"), null);
});

test("token never appears in runner logs or results", async () => {
  const request: SmRequest = async () => ({ kind: "reply", status: 403, body: { ok: false, error: "tasks_disabled", hint: "h" } });
  const sm = createSmClient({ adminApiPath: "x", readFile: () => JSON.stringify({ port: 1, token: SECRET }), request });
  const { r, logs } = runner(sm);
  const res = await r.run({ step: "search", prompt: "p", jsonSchema: schema });
  assert.ok(!JSON.stringify(res).includes(SECRET));
  assert.ok(!logs.join("\n").includes(SECRET));
});
