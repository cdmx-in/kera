# kera-cowork reference

The script calls only these routes of the Kera the key belongs to, as that person (an API key acts as its owner; it
needs `features.api_keys`, `features.cowork` and, for saved tasks, `features.cowork_schedule`).

| Command | Route |
|---|---|
| `whoami`, `setup` | `GET /api/v1/auths/` |
| `assistants`, every locality check | `GET /api/models` |
| `apps` | `GET /api/v1/tools/` (asks every app, so it shows an expired sign-in) |
| `tasks`, `task-get`, and the task lookup before each change | `GET /api/v1/cowork/schedules` |
| `preview` | `POST /api/v1/cowork/schedules/preview` |
| `test` | `POST /api/v1/cowork/test-run` (`allow_writes` false unless `--writes`) |
| `wait`, `runs` | `GET /api/v1/cowork` (the person's 200 newest Cowork chats) |
| `summary` | `GET /api/v1/chats/{id}` |
| `create` | `POST /api/v1/cowork/schedules` |
| `update-task`, `pause`, `resume`, `share-runs` | `PUT /api/v1/cowork/schedules/{id}` (only the fields sent change) |
| `run-now` | `POST /api/v1/cowork/schedules/{id}/run` |
| `delete` | `DELETE /api/v1/cowork/schedules/{id}` |
| `version`, `update`, the daily hint | `GET /api/version`, `GET /downloads/kera-cowork-skill.zip` (both public, sent without the key) |

## Task file (what `create`, `update-task`, `test` take)

```json
{
  "title": "Weekday pipeline report",
  "prompt": "The goal, in full. Up to 50,000 characters.",
  "model_id": "an id from `assistants`",
  "tool_ids": ["app id from `apps`", "..."],
  "features": null,
  "files": [],
  "frequency": "weekdays",
  "at_minute": 540,
  "weekday": 0,
  "window_start": 0,
  "window_end": 0,
  "timezone": "Asia/Kolkata",
  "enabled": true,
  "share_runs": false
}
```

- `title`: up to 120 characters; runs are titled `<title> · <day month hh:mm>`.
- `tool_ids`: app (tool server) ids; the server keeps only those that work for the person today. Built-in tools need no id.
- `features`: `null` = the assistant's defaults, or an object of switches `{"web_search": true}` (the names `assistants` lists).
- `frequency`: `hourly` (`at_minute` = minute of the hour, 0-59), `daily`, `weekdays`, `weekly` (`at_minute` = minutes after
  local midnight, 0-1439; `weekday` 0 = Sunday .. 6, weekly only). `timezone` is an IANA name; `Local` is refused.
- `window_start`, `window_end`: hourly only, minutes after local midnight (0-1439). Runs start from the first up to, not at,
  the second, across midnight when the end is earlier (`1320`, `360` = 22:00 to 06:00). Equal (`0`, `0`) = any hour.
- `test` ignores the timetable fields. `update-task` and the others accept a partial file.
- `notes` and ids are not accepted: the runs write their own notes.

## Summary fields

`chat_id, title, local, model, status, seconds, tokens {prompt, completion}, tool_calls {total, failed, by_tool
{"server/name": {calls, failed, result_chars}}}, repeated_calls [{tool, times}], compactions, left_out, has_error,
report_chars`. Hosted runs add `error`, `failed_calls [{tool, result_start}]`, `report` (up to 6,000 characters) and
`args_start` on repeated calls. A local run has `error: "<withheld...>"` and a `withheld` line instead.
`result_chars` counts the stored preview of a result, not necessarily the whole result.

## Status values (`wait`, `runs`)

`running`, `needs_input` (a question nobody can answer in an unattended run), `done`, `stopped`, `error`.
