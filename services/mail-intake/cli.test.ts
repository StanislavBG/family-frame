import { test } from "node:test";
import assert from "node:assert/strict";
import { main } from "./cli";

const ENV = {
  FF_BASE_URL: "https://ff.test",
  FF_SERVICE_TOKEN: "svc",
  INBOX_ADDRESS: "inbox@test",
  INBOX_GMAIL_CLIENT_ID: "id",
  INBOX_GMAIL_CLIENT_SECRET: "secret",
  INBOX_GMAIL_TOKEN_FILE: "/tok.json",
};

test("run builds one inbox runner per run with a fresh caller.runId", async () => {
  const built: { pipeline: string; maxSessions: number; runId: string }[] = [];
  const passed: unknown[] = [];
  const fakeRunner = { run: async () => ({ ok: false as const, reason: "failed" as const, detail: "x" }) };
  const deps = {
    env: ENV,
    readFile: () => JSON.stringify({ refresh_token: "rt" }),
    out: () => {},
    err: () => {},
    makeRunner: (o: { pipeline: "inbox"; maxSessions: number; cwd: string; runId: string }) => {
      built.push(o);
      return fakeRunner;
    },
    runOnce: (async (d: { organize?: { runner: unknown } }) => {
      passed.push(d.organize?.runner);
      return {};
    }) as never,
  };
  assert.equal(await main(["run"], deps), 0);
  assert.equal(await main(["run"], deps), 0);
  assert.equal(built.length, 2);
  for (const b of built) {
    assert.equal(b.pipeline, "inbox");
    assert.equal(b.maxSessions, 1);
    assert.match(b.runId, /^[0-9a-f-]{36}$/);
  }
  assert.notEqual(built[0].runId, built[1].runId);
  assert.deepEqual(passed, [fakeRunner, fakeRunner]);
});
