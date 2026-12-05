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
| Higgsfield generation | `HIGGSFIELD_MODE=disabled` by default. `live` needs server-side keys, a cost entered for the model, an Owner-approved budget and the media pipeline. It has never run against the live API, because no budget is approved. |
| Image-to-video | **Blocked**: it needs a hosted start-frame upload, which is not yet verified. Use text-to-video or text-to-image. |
| Development mock (`HIGGSFIELD_MODE=mock`) | Produces SVG cards labelled DEVELOPMENT MOCK. Mock takes can never reach a cut. Refused in production. |
| Media verification, rough cut, final movie | Use the Production Engineer's `server/src/media` module, plus `FFMPEG_PATH` and `FFPROBE_PATH`. Until both exist, the UI shows the blocker and generation is refused. |
| Herdr agent status | Read-only via `HERDR_HC_PATH` (`hc ls/get/read`, fixed arguments, no shell, agent terminals only). The website cannot send input. |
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
- **Completion.** A take is complete only after download and media verification. A movie is complete only after a verified render and the QA review gate (P15).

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
- **Studio:** `GET /status`, `GET /agents`, `GET /agents/:address/screen`, `GET /github`, `GET /audit`, `GET /events` (SSE)

State-changing requests must send the header `x-studio-request: 1`. The session cookie is HttpOnly and SameSite=Strict, and is marked Secure in production.

## Streamlit companion deployment (optional)

This repository includes a lightweight Streamlit companion app at `streamlit/streamlit_app.py`. It does **not** replace the Node backend; it calls an already running AI Cinema Studio API.

- Local run:
  - `pip install -r streamlit/requirements.txt`
  - `streamlit run streamlit/streamlit_app.py`
  - Set `STUDIO_API_BASE_URL` (or use sidebar input) to your API origin, e.g. `http://127.0.0.1:4680` or `https://<your-api>.onrender.com`.
- Streamlit Cloud:
  - Main file path: `streamlit/streamlit_app.py`
  - Python dependencies file: `streamlit/requirements.txt`
  - Add secrets in Streamlit settings, for example:
    - `API_BASE_URL = "https://<your-api>.onrender.com"`
    - `OWNER_PASSWORD = "<owner password>"` (optional; can be typed in UI)

Keep provider keys and owner credentials in host secret managers only; never commit them.
