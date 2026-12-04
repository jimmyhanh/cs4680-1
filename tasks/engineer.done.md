# Full-Stack Engineer (t1q): completion report

## Status

- **PR #6** (`feature/studio-website`, head `ab27752`) was merged into `main` at `ad15b99` on 2026-12-04 18:29:44 UTC by the shared `jimmyhanh` account, with **zero reviews**. That is not an approval.
- All later review fixes are on **`fix/studio-hardening`**, in a new PR against `main`. That PR awaits independent review (t1k assisting, t1r when available). Do not merge it without one.

## Deliverables

- **Backend** (`server/src`): Fastify 5 + TypeScript on SQLite (`node:sqlite`). Everything persists across restarts.
  - **Creative contract.** Bundles are validated against `templates/schemas/creative.schema.json` with Ajv.
  - **Byte-exact TypeScript ports** of `assemble_prompt` and `reference_errors`.
  - **Versioning.** Optimistic concurrency, append-only snapshots, gate locks, reopen, and continuity-stale invalidation.
  - **Gates.** P1–P15, each with concrete blockers and approver roles.
- **Single paid path** (`jobs/generation.ts`, `higgsfield/client.ts`, `services/budget.ts`):
  - budget reservation in one transaction, counted in integer hundredths of a credit and rounded up;
  - conservative liability;
  - persisted `Idempotency-Key`, attempt limits and duplicate-shot prevention;
  - bounded retries for failures that certainly never reached Higgsfield;
  - `needs_reconciliation` for ambiguous failures, never resubmitted automatically;
  - crash recovery;
  - a take is complete only after verified media.
- **Integrations:**
  - Higgsfield client locked to `https://api.higgsfield.ai` and to model paths verified in the official docs.
  - Read-only Herdr adapter (`execFile`, fixed arguments, no `send`).
  - Read-only GitHub activity for `jimmyhanh/cs4680-1`.
  - Media port for the Production Engineer's library.
  - Render service: the movie is assembled from approved, verified, non-mock takes only.
- **Security:**
  - scrypt Owner login; HttpOnly SameSite=Strict session cookie;
  - anti-CSRF header; login rate limit; strict CSP and security headers;
  - zod validation on every route;
  - media route confined to the media directory (path and symlink checks).
- **Website** (`web/src`), React 19 + Vite:
  - **Studio pages:** dashboard with an honest "what this studio cannot do" panel; new project, import and example; production floor (live attempts over SSE); studio agents (read-only screens); models and costs (Owner enters sourced costs); development activity.
  - **Project workspace:** the P1–P15 gate film strip; overview with gate approvals, hold/cancel/reopen, brief and approval record; screenplay editor (locks at P4); continuity bible with revision history; shot plan with the cinematic shot editor, written storyboards, prompt packages and the storyboard grid; budget meter, Owner approval and estimate; generation with reconciliation controls; dailies with rubric/findings review and the asset library; timeline, rough cut, final render, review and **movie download**.
  - Mocks are visibly labelled. Empty frames read "Not generated".
- **Docs:** `docs/studio-app.md` covers startup, the real-versus-blocked matrix, safeguards and the API surface.

## Review fixes on `fix/studio-hardening`

- **Generation correctness (EP review of ab27752):**
  - Media that fails verification ends in `verification_failed`, never `completed`. It keeps `last_error`, its credits stay committed, and the shot goes to `provider_failed`.
  - `submit()` re-checks in one transaction at dispatch and before every safe retry: project hold or cancel, the generation stage, the budget switch, and the cap.
    - **On hold:** dispatch pauses.
    - **Approval withdrawn:** an attempt that never reached Higgsfield is released. One with an ambiguous history goes to reconciliation.
  - `ceilCredits` turns any positive amount into at least 0.01.
- **Media integration** (ownership accepted from t1m on EP authorisation):
  - t1m's `server/src/media/index.ts` and `docs/integrations.md` are copied byte-identical, with one strict-mode `return fail(...)` narrowing fix. The originals in `exports/production-worktree` are untouched; t1m keeps the catalog audit.
  - A typed adapter (`integrations/media-adapter.ts`) replaces the dynamic loader and casts. It takes `allowedHosts` from the server-only `MEDIA_DOWNLOAD_HOSTS` (empty means fail closed, with the reason shown), caps `maxBytes` at 2,000,000,000, and never forwards the library's test hooks. A missing movie duration is a hard error.
  - Output registration is idempotent: a unique index on (project, attempt, label); a registered output is reused; a file saved before a crash is adopted after a streamed SHA-256.
- **Billing:** live paid submission is blocked in code (`higgsfield/select.ts`) until reservations use Higgsfield's authoritative USD `POST /estimate/<model path>`. No live calls were made.
- **QA findings from t1k** (`../qa-app-review/server/test/qa-t1k-repro.test.ts`, flipped into `server/test/qa-t1k-regressions.test.ts`):
  - **A:** only a take from the current prompt rev can be approved.
  - **A2:** editing a shot makes it continuity-stale.
  - **G:** the PR #7 rule is ported: only the latest, non-stale package is compared. An unknown input ID or a future input rev is rejected first, for every package, per the EP follow-up.
    - The app adds a guard: a non-stale shot's package must equal a fresh assembly before it is submitted. Shot state moves bump the shot rev, so the contract check alone can skip it.
    - **The exact error strings still need to be aligned with t1k's final contract SHA.**
  - **E:** P7 accepts approved, non-stale shots after a reopen.
  - **B:** a render stores its cut (shot to approved take) and the reopen epoch. Gates P12–P15 accept only a render that is still current, and the UI marks out-of-date renders.
  - **C:** with one Owner login, a `qa`-role review is not independent. P15 states this. Release needs an explicit Owner override with a reason, recorded as `releaseBasis: owner_override` and "OWNER OVERRIDE, not independent QA".
- **Herdr:**
  - The website no longer exposes terminal screens.
  - Only the roles in `output/registry.json`, optionally within `HERDR_WORKSPACE`, are listed, and the role name comes from the registry.
  - **Task dispatch is not implemented** (scoped out). `docs/studio-app.md` lists the safety rules any future dispatch must follow.
- **`test:media`:** Vitest runs `server/test/media.test.ts` (the real `downloadMedia` with stubbed DNS and transport, the size cap, the host allowlist, collision and crash reuse) and `server/test/media-smoke.test.ts` (real ffmpeg/ffprobe: download, inspect, assemble). With `REQUIRE_MEDIA_TOOLS=1`, missing tools or test files make it fail with exit 1.

## Follow-up on `feat/usd-estimate-task-dispatch` (EP request after PR #9)

- **Authoritative USD estimate:**
  - `LiveHiggsfieldProvider.estimate` calls `POST /estimate/<model path>` with the exact body.
  - `usdToCentsCeil` rounds up with integer arithmetic, and any positive amount costs at least 1 cent.
  - Each project has a USD ledger, with a cap the Owner approves.
  - At dispatch, the estimate is fetched first. One transaction then rechecks hold, stage, approval, the credit cap and the USD cap (other attempts included), and reserves the estimate before the POST.
  - A failed estimate is retried at most 3 times and the attempt is never sent without one. A manual resend asks for a fresh estimate.
  - Failed, nsfw and canceled attempts stay committed and are shown as refund expected.
  - Live mode is selectable again when the server has credentials.
  - Tested with a fake provider and fake fetch only. There were no credentials and no spend.
- **Herdr task dispatch:** fixed kinds and roles; task packs on local storage; fresh target metadata checks; `hc send --if idle` only; persisted receipts; ambiguous deliveries never retried automatically; strict import validation; Owner approval before anything is applied; open tasks block gates. The UI shows a blocker when agents are not configured. Tested with a fake `hc` runner; no real terminal was typed into.
- **Real media tools:** `FFMPEG_PATH=C:/Users/hohun/cs4680/tools/ffmpeg/ffmpeg.exe`, `FFPROBE_PATH=…/ffprobe.exe` and `REQUIRE_MEDIA_TOOLS=1 npm run test:media` give 7/7, including the real ffmpeg/ffprobe download → inspect → assemble smoke test.

## Verification

All run locally on Windows, Node 22.20, on the `fix/studio-hardening` tree:

| Command | Result |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm run typecheck` (server and web) | exit 0 |
| `npm test` | 68/68 Vitest tests pass. `test:media`: 5 pass; the 2 real-tool smoke tests are SKIPPED because ffmpeg is not installed on this machine. They must run in CI with `REQUIRE_MEDIA_TOOLS=1` (EP PR #8). With `REQUIRE_MEDIA_TOOLS=1` and no tools, the command exits 1, as verified. |
| `npm run build` (Vite + tsc) | exit 0 |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| `python scripts/check_repository.py`; `python -m unittest discover -s tests` | PASS; 6 tests OK |
| t1k `templates/tools/test_creative_tools.py` | 24 tests OK |

What the tests cover:

- **Creative contract:** byte-exact prompts, duplicate detection and schema-first validation matching t1k `637ec80`, schema and reference checks, gates, locks, reopen, staleness, illustrative isolation, vague-revision rejection.
- **Budget and spending:** zero or disabled budget refuses; the cap holds across shots; tiny costs round up.
- **Idempotency and failures:**
  - the persisted key is reused on resubmission;
  - safe failures retry at most 3 times, then release the reservation;
  - an ambiguous failure is never resubmitted automatically;
  - a crash during submission recovers to `needs_reconciliation`;
  - the attempt limit survives a restart;
  - failed verification is not complete.
- **Security regressions from QA's early review:**
  - transaction depth is tracked per connection;
  - `GITHUB_REPOSITORY` and the Higgsfield origin are pinned;
  - unsafe or off-origin API paths are refused;
  - credits are rounded up.
- **HTTP:** auth, CSRF, cookie flags, logout revocation, input validation, traversal, byte ranges, read-only Herdr.
- **Symlink escape:** this check runs only where symlinks can be created. Windows without the privilege skips it; Linux CI exercises it.

**Runtime check of the production build** (`node dist/server/main.js` with a throwaway data directory, `HOST=127.0.0.1`, `HIGGSFIELD_MODE=disabled`):

- Re-run on `fix/studio-hardening`:
  - Login works.
  - `/api/status` reports Higgsfield disabled and media unavailable, with reasons.
  - `/api/agents` lists only the 5 registered roles out of 19 Herdr terminals.
  - `/api/agents/t1q/screen` returns 404.
  - SPA routes return 200.

Earlier run:

- `/api/health` is OK, and SPA deep links return 200.
- Owner login works and wrong passwords are refused.
- `/api/status` reports Higgsfield disabled, media unavailable and text generation unavailable.
- The illustrative example loads.
- Live Herdr and GitHub reads return real data.
- The CSP header is present.
- I reviewed screenshots of the dashboard, overview, shots, screenplay, budget and models pages in headless Edge.

## Blockers and limitations (honest)

- **No paid generation has ever run.** Budget is zero. No Higgsfield credentials are configured, and the live client is unexercised against the real API.
- **Media:**
  - The local ffmpeg/ffprobe smoke test passes. A real Higgsfield output has never been downloaded.
  - The output CDN host is unverified, so `MEDIA_DOWNLOAD_HOSTS` is empty by default and real downloads stay refused.
- **Live generation is implemented but never exercised.** No credentials and no USD cap are approved. The estimate endpoint has only been tested against a fake.
- **No independent QA identity exists.** Release is possible only as a recorded Owner override.
- **Herdr task dispatch is implemented but not yet exercised against a real agent.** Only fake `hc` tests have run, deliberately: nothing was typed into a teammate's terminal.
- **Image-to-video is blocked** until a Higgsfield start-frame upload path is verified.
- **No text-generation provider** exists. Screenplays and bibles are written by people.
- **Model costs** must be entered by the Owner from the official pricing page. Estimates stay incomplete until then.
- **Single Owner login.** Gate approvals record the role that approved, with reviewer `owner`. Separate per-department accounts are not implemented.

## Commits

- `fix/studio-hardening`: review fixes, media integration and this report (see the PR).

- `52cf77e` feat(server): backend, creative contract, generation pipeline, integrations, tests.
- Merge of `origin/main` (QA application CI): EP-owned coordination files taken from `main` unchanged.
- The website, hardening and this report are in the feature commit that follows them on this branch.
- Includes t1k's creative-workflow branch (PR #1), merged up to `637ec80`, because the backend depends on that contract. Duplicate detection and schema-first validation are ported to match it.
