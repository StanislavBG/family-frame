# LLM calls (Portfolio RULE-17)

Portfolio RULE-17, "script drives, model writes": plain code decides what to process and check, caps, timing,
dedup, ordering and retries. A model is called only to write or judge, through one call site per project that
routes it to Session Manager Tasks (`POST /admin/tasks`) with a pinned `--model`, as one turn, text in and JSON
out, with no tools. A call that needs tools or several turns is allowed only when it is on the exception list
below, with a reason.

## The call site

`services/events-pipeline/haiku.ts` (`createHaikuRunner`) is the only place that starts a model call. It sends
the prompt in the body, appends the step's JSON schema to the prompt text, refuses `Bash`, `Edit`, `Write` and
`NotebookEdit`, and enforces a session budget per runner. The mail intake imports the same runner.

Status on 2026-12-05: every run is a Session Manager Task (`POST /admin/tasks`, `sm-tasks.ts`) on the persona
[`family-frame-haiku-4-5-20251001-high`](../.claude/agents/family-frame-haiku-4-5-20251001-high.md), which pins `claude-haiku-4-5-20251001` at effort
`high`. Each call carries `caller.pipeline` / `caller.step` (the table below), `runtime.tools` and
`runtime.allowedTools` set to the step's tools, `disableAutoMemory`, and the scratch dir as `runtime.cwd`. The
reply is read from `envelope.structured_output`, else `envelope.result`. SM's answers decide: `rate_limited`,
`429` and `503 slot_timeout` stop the runner; `403 tasks_disabled` fails and stops it. Only when the admin API is
unreachable (`admin-api.json`, env `FF_SM_ADMIN_API`, missing, or the connection still fails after one re-read)
does the runner spawn `claude -p` directly with `--model` and `--effort high` pinned, and append an import record
to a bounded spool (env `FF_SM_TASK_SPOOL`, at most 500 records and 7 days, `sm-task-spool.ts`); the next
successful SM call sends it to `POST /admin/tasks/import`. **'Scripts may run Tasks'** must stay on for family-frame in
Session Manager (Scheduler → Tasks; turned on 2026-12-05), or every run fails with `tasks_disabled`. The schema
travels in the prompt until Session Manager accepts `runtime.jsonSchema`.

## Steps

In every step, code picks the items, the batch size, the session budget (`--max-sessions`, `maxSessions: 1`
for mail), the order and the retry timing. The model's JSON is validated with Zod, and code decides what
happens next (publish, reject, reschedule, template fallback, skip).

| Pipeline / step | Code | Tools | Model's job |
| --- | --- | --- | --- |
| `events` / `search` | `search.ts` `runSearchTask` | WebSearch, WebFetch | Find event candidates for one code-planned query (area, window, category) |
| `events` / `check` | `dispatch.ts` | WebSearch, WebFetch | Re-check one due event and, when code says its official link is missing or bad, find the organizer's page |
| `events` / `verify` | `verify.ts` `verifyPicks` | WebFetch | Confirm, from the official page, a batch of 4 sign-up picks |
| `events` / `trips` | `trips.ts` `planTrip` | WebSearch, WebFetch | Research one trip of a code-chosen kind for one household |
| `events` / `explain` | `explain.ts` | none | Write why-for-household text for a batch of 12 ranked picks |
| `inbox` / `organize` | `services/mail-intake/organize.ts` | none | Classify one message (`bill`, `daily-report`, `other`) and pull out its fields |

## Exceptions

The four web steps use tools, so each is a tool-using, multi-turn call. They are the named exceptions:

1. **`events` / `search`**: events are listed on the open web. Code plans the query; the model has to search and
   read pages to return candidates. Code then normalizes, dedupes, ranks and decides what to publish.
2. **`events` / `check`**: whether an event still runs, and where its official page is, can only be read from the
   web. Code decides which events are due and whether to adopt, withdraw or reschedule from the answer.
3. **`events` / `verify`**: the official-source gate must open the official page (WebFetch only). Code decides
   which picks need the check and rejects anything unconfirmed (fail closed).
4. **`events` / `trips`**: trip research needs current places and opening details from the web. Code decides the
   household, the kind, the pool size and when an idea is replaced.

None of them gets write tools, MCP servers or a choice of the pipeline's next action.
