# Studio application: running and operating it

Owner: Full-Stack Engineer (t1q). The app runs locally and has a persistent backend. Creative rules come from `docs/creative-workflow.md`. Quality gates come from `docs/quality.md`.

## Start it locally

Requires Node 22.13 or later (for `node:sqlite`).

```sh
npm ci
cp .env.example .env
npm run hash-password          # type the Owner password; paste the printed hash into .env
# set STUDIO_SESSION_SECRET in .env to 32+ random characters
npm run build
npm start                      # http://127.0.0.1:4680
curl http://127.0.0.1:4680/api/health
```

For development with live reload, run `npm run dev`. It starts the API on port 4680 and Vite on 5173, and Vite proxies `/api`.

The database and downloaded media live in `STUDIO_DATA_DIR` (default `./data`). Git ignores that directory. Back it up to keep productions.

## What is real, what is blocked

| Area | State in this build |
| --- | --- |
| Projects, brief, screenplay, continuity bible, scenes, shots, written storyboards, reviews, gates P1–P15 | Working and persistent. Bundles are validated with the Creative Director's JSON Schema. |
| Prompt packages | Assembled deterministically from the bible. The fixture prompt is reproduced byte for byte. |
| Text generation (screenplay or bible "AI") | **Not connected.** No provider is approved. People write everything, and the UI says so. |
| Higgsfield generation | `HIGGSFIELD_MODE=disabled` by default. `live` needs server-side keys (`HF_API_KEY_ID`, `HF_API_KEY_SECRET`), an Owner-approved **USD cap**, and the media pipeline. **Each live attempt** asks Higgsfield for its authoritative estimate for the exact request body (`POST /estimate/<model path>`, `{ "usd": "0.094" }`). The estimate is rounded up to whole cents with integer arithmetic. One transaction then rechecks hold, stage, approval and caps (other attempts included) and reserves the estimate. Only then is the request sent. Implemented and tested against a fake provider only. **Nothing has ever been sent to the live API**: no credentials or budget are approved. |
| Image-to-video | **Blocked**: it needs a hosted start-frame upload, which is not yet verified. Use text-to-video or text-to-image. |
| Development mock (`HIGGSFIELD_MODE=mock`) | Produces SVG cards labelled DEVELOPMENT MOCK. Mock takes can never reach a cut. Refused in production. |
| Media download, verification, rough cut, final movie | The Production Engineer's `server/src/media` library (integrated in this tree), bound by a typed adapter (`integrations/media-adapter.ts`) to server-only settings: `FFMPEG_PATH`, `FFPROBE_PATH` and the `MEDIA_DOWNLOAD_HOSTS` allowlist. Missing tools or an empty allowlist leave media unavailable, with that reason shown, and generation refused. The Higgsfield output CDN host is **not yet verified**, so no default host is trusted. Downloads are capped at the library's 2,000,000,000 bytes. |
| Herdr agent status | Read-only via `HERDR_HC_PATH` (`hc ls/get`, fixed arguments, no shell). Only the roles in `output/registry.json` (optionally within `HERDR_WORKSPACE`) are listed, and the role name comes from the registry. **Terminal screens are not exposed**: they can contain credentials. The website cannot send input. |
| Herdr task dispatch (Overview, Agent tasks) | Two fixed kinds, each tied to a registered role: **Logline and synopsis** (draft or brief) and **Screenplay draft** (screenplay draft), both for the Creative Director. No free-form command can be sent.<br>**Writing the pack:** the server writes `TASK.md` and `context.json` to `<data>/tasks/<project>/<task>/`.<br>**Checking the target:** just before sending, it re-reads the role's live `hc get` metadata. The terminal must be live, reporting agent status, not a shell, in `HERDR_WORKSPACE`, labelled with the matching role, and **idle**.<br>**Sending:** one server-built notice, via `hc send --if idle --json` (never `--force`). The Owner's instructions stay in the pack.<br>**Receipts:** every outcome is persisted. Delivered: hc confirmed. Refused: hc typed nothing. Ambiguous: timeout or unknown output. Target rejected. **Ambiguous deliveries are never retried automatically**: the Owner either records that the notice arrived or explicitly resends.<br>**Results:** `result.json` is imported through a strict per-kind validator, so a screenplay must tag every scene. It is applied only on Owner approval, and only if the project is still at the task's stage. Open tasks block the next gate.<br>**Not configured:** without Herdr or a registry, the UI shows an explicit blocker. |
| Independent QA | **Not available.** There is one login, the Owner. A `qa`-role review from it is the Owner's judgement, and P15 says so. Release then needs an explicit Owner override with a reason. It is stored as `releaseBasis: owner_override`, and the gate records say "OWNER OVERRIDE, not independent QA". |
| GitHub activity | Read-only for `jimmyhanh/cs4680-1` only. |

## Spending safeguards

- **Single path.** Every paid call goes through `GenerationService` and the Higgsfield client. The client only talks to `https://api.higgsfield.ai` and refuses redirects.
- **Reservation before sending.** An attempt reserves its whole estimated cost in one SQLite transaction, which also checks:
  - the project stage (P10 or later),
  - the shot state,
  - that the shot has no attempt already open,
  - the per-shot attempt limit,
  - the budget switch and cap.
  Costs are integer hundredths of a credit, rounded up.
- **Restart safety.** Each attempt has a persisted ID and an `Idempotency-Key`: `project:shot:attempt:r<prompt rev>`. Both survive restarts.
- **Failure handling.**
  - Failures that certainly never reached Higgsfield are retried a bounded number of times: at most 3 submissions.
  - Timeouts and 5xx responses become `needs_reconciliation`. They are **never resent automatically**. The Owner checks, then chooses to look up, resend with the same key, or abandon.
  - Credits for failed or abandoned takes stay counted.
- **Dispatch re-check.** Approval is checked again at dispatch, in the transaction that marks an attempt `submitting`, and again before every safe retry. The check covers project hold or cancel, the generation stage, the budget switch, and the cap.
  - **On hold:** dispatch pauses.
  - **Approval withdrawn:** an attempt that never reached Higgsfield is released. One with an ambiguous history goes to reconciliation and is never released.
- **Estimate versus actual.** Reserved and committed USD amounts are Higgsfield's estimates, not charges read from the account.
  - Failed, nsfw and canceled attempts stay committed. Higgsfield documents automatic refunds for them, so they are also shown as **refund expected, not confirmed**.
  - A charge or refund is never inferred.
  - The credit figures are the Owner's planning numbers and do not bind spending.
- **USD estimate failures.** An estimate never creates work, so a failed estimate is retried at most 3 times. The attempt is never sent without one. A manual resend asks for a fresh estimate.
- **Completion.**
  - A take is complete only after download and media verification.
  - A take whose media fails verification ends in `verification_failed`. Its credits stay committed and the reason is kept.
  - Downloads register each output idempotently. An output already registered, or a file saved before a crash, is reused instead of being downloaded again.
  - A take can be approved only if it was made from the shot's current prompt rev. Editing a shot makes it continuity-stale.
  - A movie is complete only after a verified render that is still **current** and the P15 gate. A current render was made from exactly the takes approved now, and not before the latest reopen.

## API surface (all under `/api`, Owner session required except health and auth)

- **Projects:**
  - `GET /projects`, `POST /projects`, `POST /projects/example`, `POST /projects/import`
  - `GET /projects/:id`, `DELETE /projects/:id`, `PATCH /projects/:id/brief`, `PUT /projects/:id/screenplay`
  - `POST /projects/:id/transition`, `POST /projects/:id/reopen`, `PUT /projects/:id/max-attempts`, `GET /projects/:id/export`
- **Bible and shots:**
  - `POST /projects/:id/entities/:collection`, `PATCH /projects/:id/entities/:collection/:entityId`, `POST …/retire`
  - `GET /projects/:id/history/:entityId`, `PUT /projects/:id/storyboard/written-boards`
- **Prompts and reviews:**
  - `POST /projects/:id/shots/:shotId/prompt`, `POST /projects/:id/shots/:shotId/review`
  - `POST /projects/:id/reviews`
- **Money:**
  - `POST /projects/:id/estimate`, `GET|PUT /projects/:id/budget`
  - `GET /models`, `PUT /models/:modelId/cost`
- **Generation:**
  - `POST /projects/:id/shots/:shotId/attempts`
  - `GET /jobs`, `GET /jobs/:jobId`, `POST /jobs/:jobId/cancel`, `POST /jobs/:jobId/reconcile`
- **Media:**
  - `GET /projects/:id/assets`
  - `GET /assets/:assetId/file`: Range support, `?download=1`, confined to the media directory, symlinks included
  - `GET /projects/:id/timeline`, `GET|POST /projects/:id/renders`
- **Studio:** `GET /status`, `GET /agents` (registered roles, status only), `GET /github`, `GET /audit`, `GET /events` (SSE)

State-changing requests must send the header `x-studio-request: 1`. The session cookie is HttpOnly and SameSite=Strict, and is marked Secure in production.
