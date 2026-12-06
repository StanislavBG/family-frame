# mail-intake

Local job (systemd timer, every 5 minutes) that reads the operator's Gmail inbox and delivers forwarded mail to households through the Family Frame service API.

Setup, commands and rules: [docs/household-email.md](../../docs/household-email.md).

Organize calls Haiku through the shared runner (`services/events-pipeline/haiku.ts`), which sends each call to Session Manager Tasks (`POST /admin/tasks`, caller `inbox` / `organize`). Only when Session Manager's admin API is unreachable (`FF_SM_ADMIN_API`) does it run `claude -p` directly with the model pinned and spool an import record (`FF_SM_TASK_SPOOL`) for the next successful call. A human must turn on 'Scripts may run Tasks' for family-frame in Session Manager, or organize fails with `tasks_disabled`. Details: [docs/llm-calls.md](../../docs/llm-calls.md).
