# Full-Stack Engineer (t1q): completion report

Branch `feature/studio-website`. PR against `main`, awaiting independent QA review (t1r). Nothing is merged.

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

## Verification

All run locally on Windows, Node 22.20, on the final tree:

| Command | Result |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm run typecheck` (server and web) | exit 0 |
| `npm test` | 48/48 Vitest tests pass. `test:media` SKIPPED: no media tests yet (t1m module not delivered) |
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

**Runtime check of the production build** (`npm start` against a temporary data directory):

- `/api/health` is OK, and SPA deep links return 200.
- Owner login works and wrong passwords are refused.
- `/api/status` reports Higgsfield disabled, media unavailable and text generation unavailable.
- The illustrative example loads.
- Live Herdr and GitHub reads return real data.
- The CSP header is present.
- I reviewed screenshots of the dashboard, overview, shots, screenplay, budget and models pages in headless Edge.

## Blockers and limitations (honest)

- **No paid generation has ever run.** Budget is zero. No Higgsfield credentials are configured, and the live client is unexercised against the real API.
- **Media verification and movie assembly** wait for t1m's `server/src/media` module, plus `FFMPEG_PATH`/`FFPROBE_PATH`. Until then, generation is refused and the UI shows the blocker. The adapter in `main.ts` passes `mediaRoot`, `ffprobePath` and `ffmpegPath` as t1m specified. It must be checked against the delivered module.
- **Image-to-video is blocked** until a Higgsfield start-frame upload path is verified.
- **No text-generation provider** exists. Screenplays and bibles are written by people.
- **Model costs** must be entered by the Owner from the official pricing page. Estimates stay incomplete until then.
- **Single Owner login.** Gate approvals record the role that approved. Separate per-department accounts are not implemented.

## Commits

- `52cf77e` feat(server): backend, creative contract, generation pipeline, integrations, tests.
- Merge of `origin/main` (QA application CI): EP-owned coordination files taken from `main` unchanged.
- The website, hardening and this report are in the feature commit that follows them on this branch.
- Includes t1k's creative-workflow branch (PR #1), merged up to `637ec80`, because the backend depends on that contract. Duplicate detection and schema-first validation are ported to match it.
