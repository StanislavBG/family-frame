import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSmClient, type SmReply, type SmTransport } from "./sm-tasks";
import { createSmTaskSpool, type ImportRecord, type SmTaskSpool } from "./sm-task-spool";

// The only place the pipeline starts Claude sessions (Portfolio RULE-17). Each run is a
// Session Manager Task (POST /admin/tasks) on the pinned persona below, labelled with
// caller {pipeline, step}. Only when the admin API is unreachable does it spawn
// `claude -p` directly (model + effort pinned) and spool an import record.
export const HAIKU_MODEL = "claude-haiku-4-5-20251001";
export const HAIKU_EFFORT = "high";
/** Persona in .claude/agents/ that pins model + effort for SM Tasks. */
export const SM_AGENT = "family-frame-haiku-4-5-20251001-high";
export const SM_SLOT_WAIT_SEC = 600;
/** body.cwd: the repo root, two levels above this file. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DEFAULT_TIMEOUT_MS = 360000;
const KILL_GRACE_MS = 5000;
const RATE_LIMIT_RE = /rate[\s_-]?limit|usage[\s_-]?limit|too many requests|\b429\b/i;

export interface HaikuChild {
  stdin: { write(chunk: string): unknown; end(): unknown } | null;
  stdout: { on(event: "data", cb: (chunk: Buffer | string) => void): unknown } | null;
  stderr: { on(event: "data", cb: (chunk: Buffer | string) => void): unknown } | null;
  on(event: "close", cb: (code: number | null) => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): unknown;
}

export type HaikuSpawn = (
  command: string,
  args: string[],
  options: { cwd: string },
) => HaikuChild;

export type HaikuFailureReason =
  | "timeout"
  | "rate-limited"
  | "budget-exhausted"
  | "bad-output"
  | "failed";

export type HaikuResult =
  | { ok: true; data: unknown; costUsd?: number }
  | { ok: false; reason: HaikuFailureReason; detail: string };

export type HaikuStep = "search" | "check" | "verify" | "trips" | "explain" | "organize";
export type HaikuPipeline = "events" | "inbox";

export interface HaikuRunInput {
  /** caller.step in the SM Task ledger. */
  step: HaikuStep;
  prompt: string;
  jsonSchema: unknown;
  tools?: string[];
  /** Overrides the runner's caller.runId for this Task (e.g. one runner shared across watch households). */
  runId?: string;
}

export interface HaikuRunnerOptions {
  spawn?: HaikuSpawn;
  /** caller.pipeline in the SM Task ledger. */
  pipeline: HaikuPipeline;
  runId?: string;
  /** Session Manager transport; defaults to admin-api.json discovery. */
  sm?: SmTransport;
  spool?: SmTaskSpool;
  log?: (line: string) => void;
  maxSessions: number;
  timeoutMs?: number;
  cwd: string;
  killGraceMs?: number;
}

export interface HaikuRunner {
  run(input: HaikuRunInput): Promise<HaikuResult>;
}

/** Labels every Task the runner sends with `runId` as caller.runId; keeps the runner's other methods (usage). */
export function withRunId<R extends HaikuRunner>(runner: R, runId: string): R {
  return Object.assign(Object.create(runner) as R, { run: (input: HaikuRunInput) => runner.run({ ...input, runId }) });
}

export interface HaikuUsage {
  sessions: number;
  ok: number;
  refused: number;
  failures: Record<HaikuFailureReason, number>;
  costUsd: number;
  totalMs: number;
}

export interface MeteredHaikuRunner extends HaikuRunner {
  usage(): HaikuUsage;
}

const FORBIDDEN_TOOLS = new Set(["Bash", "Edit", "Write", "NotebookEdit"]);

const fail = (reason: HaikuFailureReason, detail: string): HaikuResult => ({
  ok: false,
  reason,
  detail,
});

function stripFences(text: string): string {
  const trimmed = text.trim();
  const m = /^```[a-zA-Z0-9]*\s*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return m ? m[1].trim() : trimmed;
}

function parseOutput(stdout: string): HaikuResult {
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    return fail("bad-output", "claude stdout was not JSON");
  }
  return parseEnvelope(envelope);
}

function parseEnvelope(envelope: unknown, smCostUsd?: unknown): HaikuResult {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return fail("bad-output", "claude output was not a result object");
  }
  const env = envelope as Record<string, unknown>;
  if (Array.isArray(env.permission_denials) && env.permission_denials.length > 0) {
    const names = new Set<string>();
    for (const d of env.permission_denials) {
      const name = (d as { tool_name?: unknown } | null)?.tool_name;
      names.add(typeof name === "string" ? name : "unknown");
    }
    return fail("failed", `tool permission denied: ${Array.from(names).join(", ")}`);
  }
  const costUsd = typeof smCostUsd === "number" ? smCostUsd : typeof env.total_cost_usd === "number" ? env.total_cost_usd : undefined;
  const withCost = (data: unknown): HaikuResult =>
    costUsd === undefined ? { ok: true, data } : { ok: true, data, costUsd };
  if (env.structured_output !== undefined && env.structured_output !== null) {
    return withCost(env.structured_output);
  }
  if (typeof env.result !== "string") {
    return fail("bad-output", "result has neither structured_output nor text");
  }
  try {
    return withCost(JSON.parse(stripFences(env.result)));
  } catch {
    return fail("bad-output", "result text was not valid JSON");
  }
}

function schemaBlock(schema: unknown): string {
  // TODO(SM runtime.jsonSchema): Session Manager has no runtime.jsonSchema yet (feedback session
  // tasks-add-runtime-jsonschema-json-schema-so-stru-11fc39cc); its strict schema rejects the key,
  // so the schema travels in the prompt text until that lands.
  return `\n\nReply with only one JSON value (no prose, no code fences) that matches this JSON Schema:\n${JSON.stringify(schema)}\n`;
}

interface DirectOutcome {
  result: HaikuResult;
  status: "ok" | "error" | "timeout" | "rate_limited" | "spawn_failed";
  exitCode: number | null;
  stdout: string;
  envelope?: Record<string, unknown>;
}

export function createHaikuRunner(opts: HaikuRunnerOptions): MeteredHaikuRunner {
  const spawnFn: HaikuSpawn = opts.spawn ?? ((c, a, o) => nodeSpawn(c, a, { cwd: o.cwd, stdio: ["pipe", "pipe", "pipe"] }) as unknown as HaikuChild);
  const sm: SmTransport = opts.sm ?? createSmClient();
  const spool: SmTaskSpool = opts.spool ?? createSmTaskSpool();
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  const httpTimeoutMs = (SM_SLOT_WAIT_SEC + timeoutSec + 60) * 1000;
  const killGraceMs = opts.killGraceMs ?? KILL_GRACE_MS;
  const missionId = `family-frame-${opts.pipeline}`;
  let started = 0;
  let rateLimited = false;
  let stopped: { reason: HaikuFailureReason; detail: string } | undefined;
  const meter: HaikuUsage = {
    sessions: 0,
    ok: 0,
    refused: 0,
    failures: { timeout: 0, "rate-limited": 0, "budget-exhausted": 0, "bad-output": 0, failed: 0 },
    costUsd: 0,
    totalMs: 0,
  };
  const refuse = (reason: HaikuFailureReason, detail: string): HaikuResult => {
    meter.refused += 1;
    return fail(reason, detail);
  };

  function runDirect(prompt: string, input: HaikuRunInput, tools: string[]): Promise<DirectOutcome> {
    const args = [
      "-p",
      "--model", HAIKU_MODEL,
      "--effort", HAIKU_EFFORT,
      "--output-format", "json",
      "--json-schema", JSON.stringify(input.jsonSchema),
      "--tools", tools.join(","),
      "--allowedTools", tools.join(","),
      "--no-session-persistence",
      "--strict-mcp-config",
      "--permission-mode", "dontAsk",
    ];
    return new Promise<DirectOutcome>((resolveRun) => {
      let settled = false;
      let stdout = "";
      let stderr = "";
      let killTimer: NodeJS.Timeout | undefined;
      let child: HaikuChild;
      const finish = (o: DirectOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveRun(o);
      };
      try {
        child = spawnFn(process.env.CLAUDE_BIN || "claude", args, { cwd: opts.cwd });
      } catch (err) {
        resolveRun({ result: fail("failed", `spawn failed: ${(err as Error).message}`), status: "spawn_failed", exitCode: null, stdout: "" });
        return;
      }
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), killGraceMs);
        killTimer.unref?.();
        finish({ result: fail("timeout", `no result within ${timeoutMs}ms`), status: "timeout", exitCode: null, stdout });
      }, timeoutMs);
      child.stdout?.on("data", (c) => { stdout += c.toString(); });
      child.stderr?.on("data", (c) => { stderr += c.toString(); });
      child.on("error", (err) => finish({ result: fail("failed", `spawn error: ${err.message}`), status: "spawn_failed", exitCode: null, stdout }));
      child.on("close", (code) => {
        if (killTimer) clearTimeout(killTimer);
        if (settled) return;
        let envelope: Record<string, unknown> | undefined;
        try {
          const j = JSON.parse(stdout);
          if (j && typeof j === "object" && !Array.isArray(j)) envelope = j as Record<string, unknown>;
        } catch { /* handled below */ }
        const isError = code !== 0 || envelope?.is_error === true;
        const resultText = typeof envelope?.result === "string" ? envelope.result : "";
        const haystack = isError ? `${stderr}\n${resultText}\n${envelope ? "" : stdout}` : stderr;
        const base = { exitCode: code, stdout, envelope };
        if (RATE_LIMIT_RE.test(haystack)) {
          finish({ ...base, result: fail("rate-limited", (stderr || resultText).trim().slice(0, 500)), status: "rate_limited" });
          return;
        }
        if (isError) {
          finish({ ...base, result: fail("failed", `exit ${code}: ${(stderr || resultText || stdout).trim().slice(0, 500)}`), status: "error" });
          return;
        }
        finish({ ...base, result: parseOutput(stdout), status: "ok" });
      });
      child.stdin?.write(prompt);
      child.stdin?.end();
    });
  }

  function mapSmReply(r: Exclude<SmReply, { kind: "unreachable" }>): HaikuResult {
    if (r.kind === "error") {
      return /no reply within/.test(r.detail) ? fail("timeout", `session manager: ${r.detail}`) : fail("failed", `session manager: ${r.detail}`);
    }
    const b = r.body;
    const errCode = typeof b.error === "string" ? b.error : "";
    if (r.status === 200) {
      const status = typeof b.status === "string" ? b.status : "";
      switch (status) {
        case "ok": {
          const parsed = parseEnvelope(b.envelope, b.costUsd);
          if (!parsed.ok && b.envelope == null) return fail("bad-output", "session manager reply had no envelope");
          return parsed;
        }
        case "rate_limited": {
          rateLimited = true;
          const q = b.quota as { resetsAt?: unknown } | undefined;
          return fail("rate-limited", `session manager task rate_limited${typeof q?.resetsAt === "string" ? ` until ${q.resetsAt}` : ""}`);
        }
        case "timeout":
          return fail("timeout", `session manager task timed out after ${timeoutSec}s`);
        default:
          return fail("failed", `session manager task ${status || "unknown status"}`);
      }
    }
    if (r.status === 429 || (r.status === 503 && errCode === "slot_timeout")) {
      stopped = { reason: "budget-exhausted", detail: `session manager ${r.status} ${errCode}` };
      return fail("budget-exhausted", `session manager ${r.status} ${errCode}`);
    }
    if (r.status === 403 && errCode === "tasks_disabled") {
      const hint = typeof b.hint === "string" ? b.hint : "turn on 'Scripts may run Tasks' for family-frame";
      stopped = { reason: "failed", detail: `tasks_disabled: ${hint}` };
      return fail("failed", `tasks_disabled: ${hint}`);
    }
    return fail("failed", `session manager HTTP ${r.status}${errCode ? ` ${errCode}` : ""}`);
  }

  async function run(input: HaikuRunInput): Promise<HaikuResult> {
    if (rateLimited) return refuse("budget-exhausted", "stopped after rate limit");
    if (stopped) return refuse(stopped.reason, `stopped: ${stopped.detail}`);
    if (started >= opts.maxSessions) {
      return refuse("budget-exhausted", `session budget of ${opts.maxSessions} used`);
    }
    const tools = input.tools ?? ["WebSearch", "WebFetch"];
    const bad = tools.find((t) => FORBIDDEN_TOOLS.has(t));
    if (bad) return refuse("failed", `tool not allowed: ${bad}`);
    started += 1;
    meter.sessions += 1;
    const startedAt = Date.now();
    const record = (r: HaikuResult): HaikuResult => {
      meter.totalMs += Date.now() - startedAt;
      if (r.ok) {
        meter.ok += 1;
        if (r.costUsd !== undefined) meter.costUsd += r.costUsd;
      } else {
        meter.failures[r.reason] += 1;
        if (r.reason === "rate-limited") rateLimited = true;
      }
      return r;
    };

    const prompt = input.prompt + schemaBlock(input.jsonSchema);
    const callerRunId = input.runId ?? opts.runId;
    const caller = { pipeline: opts.pipeline, step: input.step, ...(callerRunId ? { runId: callerRunId } : {}), attempt: 0 };
    const body = {
      cwd: REPO_ROOT,
      agent: SM_AGENT,
      missionId,
      prompt,
      timeoutSec,
      slotWaitSec: SM_SLOT_WAIT_SEC,
      priority: "batch",
      caller,
      runtime: {
        outputFormat: "json",
        cwd: opts.cwd,
        tools,
        allowedTools: tools,
        disableAutoMemory: true,
      },
    };

    let reply: SmReply;
    try {
      reply = await sm.post("/admin/tasks", body, httpTimeoutMs);
    } catch (e) {
      reply = { kind: "error", detail: e instanceof Error ? e.message : String(e) };
    }

    if (reply.kind !== "unreachable") {
      const result = mapSmReply(reply);
      if (reply.kind === "reply" && reply.status === 200) {
        await spool.flush(sm, REPO_ROOT, log).catch((e) => log(`sm-task-spool: flush failed: ${e instanceof Error ? e.message : String(e)}`));
      }
      return record(result);
    }

    // Fallback rule: only when the admin API is unreachable.
    log(`haiku: session manager unreachable (${reply.detail}); running claude directly and spooling an import record`);
    const out = await runDirect(prompt, input, tools);
    const usage = out.envelope?.usage;
    const rec: ImportRecord = {
      importId: `family-frame-${opts.pipeline}-${input.step}-${randomUUID()}`,
      model: HAIKU_MODEL,
      effort: HAIKU_EFFORT,
      agent: SM_AGENT,
      missionId,
      caller,
      startedAt: new Date(startedAt).toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt),
      status: out.status,
      exitCode: out.exitCode,
      ...(usage && typeof usage === "object" ? { usage } : {}),
      ...(typeof out.envelope?.total_cost_usd === "number" ? { costUsd: out.envelope.total_cost_usd } : {}),
      prompt: prompt.slice(0, 200_000),
      output: out.stdout.slice(0, 200_000),
    };
    spool.append(rec);
    return record(out.result);
  }

  const usage = (): HaikuUsage => ({ ...meter, failures: { ...meter.failures } });

  return { run, usage };
}
