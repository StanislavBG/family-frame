import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SmTransport } from "./sm-tasks";

// Bounded JSONL spool of direct `claude -p` runs made while Session Manager was unreachable.
// Flushed to POST /admin/tasks/import on the next successful SM call.

export const SPOOL_MAX_RECORDS = 500;
export const SPOOL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const IMPORT_BATCH = 100;

export interface ImportRecord {
  importId: string;
  model: string;
  missionId: string;
  startedAt: string;
  durationMs: number;
  status: string;
  [key: string]: unknown;
}

export interface SmTaskSpool {
  append(record: ImportRecord): void;
  flush(sm: SmTransport, cwd: string, log: (line: string) => void): Promise<void>;
}

export function defaultSpoolPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.FF_SM_TASK_SPOOL?.trim() || join(homedir(), ".local", "state", "family-frame", "sm-task-spool.jsonl");
}

export function createSmTaskSpool(path: string = defaultSpoolPath(), now: () => number = Date.now): SmTaskSpool {
  const load = (): ImportRecord[] => {
    let text: string;
    try { text = readFileSync(path, "utf8"); } catch { return []; }
    const out: ImportRecord[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as ImportRecord;
        const t = Date.parse(r.startedAt);
        if (Number.isFinite(t) && now() - t <= SPOOL_MAX_AGE_MS) out.push(r);
      } catch { /* drop a corrupt line */ }
    }
    return out.slice(-SPOOL_MAX_RECORDS);
  };
  const save = (records: ImportRecord[]) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, records.map((r) => JSON.stringify(r) + "\n").join(""), { mode: 0o600 });
  };
  return {
    append(record) {
      try {
        const records = load();
        records.push(record);
        save(records.slice(-SPOOL_MAX_RECORDS));
      } catch { /* the spool is best effort; never break a run */ }
    },
    async flush(sm, cwd, log) {
      let records: ImportRecord[];
      try { records = load(); } catch { return; }
      if (records.length === 0) return;
      let sent = 0;
      try {
        while (sent < records.length) {
          const batch = records.slice(sent, sent + IMPORT_BATCH);
          const r = await sm.post("/admin/tasks/import", { cwd, records: batch }, 60000);
          if (r.kind !== "reply" || r.status !== 200) {
            log(`sm-task-spool: import stopped (${r.kind === "reply" ? `HTTP ${r.status} ${String(r.body.error ?? "")}` : r.detail}); ${records.length - sent} kept`);
            break;
          }
          const rejected = Array.isArray(r.body.rejected) ? r.body.rejected.length : 0;
          if (rejected > 0) log(`sm-task-spool: ${rejected} record(s) rejected by import`);
          sent += batch.length;
        }
      } catch (e) {
        log(`sm-task-spool: import failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (sent === 0) return;
      try { save(load().filter((r) => !records.slice(0, sent).some((s) => s.importId === r.importId))); }
      catch (e) { log(`sm-task-spool: rewrite failed: ${e instanceof Error ? e.message : String(e)}`); }
    },
  };
}
