import { request as httpRequest } from "node:http";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// HTTP client for Session Manager Tasks (POST /admin/tasks, POST /admin/tasks/import).
// Contract: session-manager-operations/architecture/tasks.md in the session-manager repo.
// The bearer token is read from admin-api.json and never put in a log line, an error or a reply.

export interface AdminApi { port: number; token: string }

export type SmReply =
  | { kind: "reply"; status: number; body: Record<string, unknown> }
  | { kind: "unreachable"; detail: string }
  | { kind: "error"; detail: string };

/** What haiku.ts talks to; tests inject a fake. */
export interface SmTransport {
  post(path: string, body: unknown, timeoutMs: number): Promise<SmReply>;
}

/** One raw HTTP exchange; injectable so the re-read logic is testable without a socket. */
export type SmRequest = (api: AdminApi, path: string, body: unknown, timeoutMs: number) => Promise<SmReply>;

export function defaultAdminApiPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.FF_SM_ADMIN_API?.trim() || join(homedir(), ".claude", "session-manager", "admin-api.json");
}

export function readAdminApi(path: string, read: (p: string) => string = (p) => readFileSync(p, "utf8")): AdminApi | null {
  try {
    const j = JSON.parse(read(path)) as { port?: unknown; token?: unknown };
    if (typeof j.port !== "number" || !Number.isInteger(j.port) || j.port <= 0 || j.port > 65535) return null;
    if (typeof j.token !== "string" || j.token.length === 0) return null;
    return { port: j.port, token: j.token };
  } catch {
    return null;
  }
}

const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EADDRNOTAVAIL", "EHOSTUNREACH", "ENETUNREACH"]);

export const nodeSmRequest: SmRequest = (api, path, body, timeoutMs) =>
  new Promise<SmReply>((resolve) => {
    const payload = Buffer.from(JSON.stringify(body));
    let done = false;
    const settle = (r: SmReply) => { if (!done) { done = true; resolve(r); } };
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: api.port,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": payload.length,
          Authorization: `Bearer ${api.token}`,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", (e) => settle({ kind: "error", detail: `response error: ${e.message}` }));
        res.on("end", () => {
          let parsed: Record<string, unknown> = {};
          try {
            const j = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (j && typeof j === "object" && !Array.isArray(j)) parsed = j as Record<string, unknown>;
          } catch { /* non-JSON body: empty object */ }
          settle({ kind: "reply", status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error(`no reply within ${timeoutMs}ms`), { code: "ETIMEDOUT_FF" })));
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code && UNREACHABLE_CODES.has(e.code)) settle({ kind: "unreachable", detail: e.code });
      else if (e.code === "ETIMEDOUT_FF") settle({ kind: "error", detail: e.message });
      else settle({ kind: "error", detail: `http error: ${e.code ?? e.message}` });
    });
    req.end(payload);
  });

export interface SmClientOptions {
  adminApiPath?: string;
  readFile?: (p: string) => string;
  request?: SmRequest;
}

/**
 * Discovery + one re-read: a missing/unreadable admin-api.json, or a connection error that persists
 * after re-reading the file, is "unreachable". A 401 triggers the same re-read (the token changes at
 * every app boot); a 401 that persists is returned as SM's reply (-> 'failed'), never a direct fallback.
 */
export function createSmClient(opts: SmClientOptions = {}): SmTransport {
  const path = opts.adminApiPath ?? defaultAdminApiPath();
  const request = opts.request ?? nodeSmRequest;
  let api: AdminApi | null = null;
  return {
    async post(p, body, timeoutMs) {
      if (!api) api = readAdminApi(path, opts.readFile);
      if (!api) return { kind: "unreachable", detail: "admin-api.json missing or unreadable" };
      let r = await request(api, p, body, timeoutMs);
      if (r.kind === "unreachable" || (r.kind === "reply" && r.status === 401)) {
        api = readAdminApi(path, opts.readFile);
        if (!api) return { kind: "unreachable", detail: "admin-api.json missing or unreadable" };
        r = await request(api, p, body, timeoutMs);
      }
      return r;
    },
  };
}
