# Production integrations

Evidence checked 2026-12-04. Public documentation verification is not authenticated account verification. Initialization permits zero paid generations and no external media uploads.

## Ownership and runtime

The application uses Node 22 and TypeScript. The application engineer owns the sole GenerationService, database transactions, provider adapter, authenticated routes, and UI. Production supplies isolated media processing functions and tests. No media function submits generation requests or receives provider credentials.

## Higgsfield evidence

Discovery starts at https://open.higgsfield.ai/explore and https://docs.higgsfield.ai/docs/llms.txt. Follow the selected model's documentation; the supplementary OpenAPI document is not a complete model catalog.

Independently followed catalog links to these seeded routes:

| Model path | Verified parameter constraints | Official evidence |
| --- | --- | --- |
| higgsfield-ai/soul/standard | Required prompt; batch_size 1 or 4; resolution 720p/1080p; seed 1..1000000; style_strength 0..1; aspect_ratio 9:16,16:9,4:3,3:4,1:1,2:3,3:2; optional style_id and enhance_prompt | https://open.higgsfield.ai/models/higgsfield-ai/soul/standard/api-reference |
| kling-video/v3.0/pro/text-to-video | duration integer 3..15; sound on/off; cfg_scale 0..1; aspect_ratio 16:9,9:16,1:1; optional prompt, elements, multi_shots, multi_prompt | https://open.higgsfield.ai/models/kling-video/v3.0/pro/text-to-video/api-reference |
| wan/v2.6/image-to-video | Required prompt and image_url; duration 5/10/15; resolution 480p/720p/1080p; seed -1..10000000; optional audio_url, negative_prompt, multi_shots, prompt_extend | https://open.higgsfield.ai/models/wan/v2.6/image-to-video/api-reference |

Kling's API page contains a naming inconsistency: its prose says Standard although its title and endpoint say Pro. Its rendered multi_prompt field lacks nested constraints. Do not fabricate these constraints or silently switch endpoints. Keep unimplemented options visible as unavailable pending schema verification; validate the supported subset strictly server-side. Revalidate schemas and authenticated estimates before enabling paid jobs. Documentation examples and public list prices are not budget approvals or actual costs.

REST credentials stay server-side using Authorization: Key with the complete copied key. https://open.higgsfield.ai/quick-start describes HF_API_KEY; SDK variable names differ. Avoid automatically logging provider response bodies, prompts, signed URLs, or secrets.

https://docs.higgsfield.ai/docs/concepts/requests.md documents queued/in_progress/completed/failed/nsfw/canceled, request_id persistence, returned status/cancel URLs, and image/video/audio outputs. Validate returned URLs against the exact provider origin before attaching credentials. Cancellation can return 202 with an empty body; do not require JSON or claim a running job was canceled locally.

https://docs.higgsfield.ai/docs/concepts/errors.md documents correlation IDs and idempotency. Studio policy is stricter than its suggested automatic POST retry: ambiguous submission errors must retain reservations and enter needs_reconciliation, never blind resubmission. Offline fakes must exercise timeout-after-acceptance and concurrent duplicate intent.

https://docs.higgsfield.ai/docs/concepts/billing-and-retention.md documents estimates and expiring outputs. Preserve actual cost as unknown unless returned by an authoritative billing source; an estimate is not actual spend. Download successful outputs before expiry to private external-to-Git media storage.

## Environment verification

Node v22.20.0 is installed. Neither ffmpeg nor ffprobe was found on PATH, including a host-side check. Require configured server executable paths and report missing binaries explicitly. Higgsfield plugin discovery found an available but uninstalled plugin; no authenticated Higgsfield calls have been made. No credentials were printed or copied into files.

Herdr 0.1.23 is available outside the sandbox at C:/Users/hohun/AppData/Local/Programs/herdr-core/hc.exe. Verified --help, --skill, get, label, send, and read. Pane t1m is registered as production. Monitoring should use fixed get/ls/read operations with validated pane IDs, never a browser-controlled shell command. Sends are only for authorized agent coordination.

## Security and review boundary

Media storage must be a server-owned directory excluded from Git. Users select persisted asset IDs, never arbitrary local paths, executable paths, URL allowlists, command arguments, or review booleans. The backend resolves these from its database and owner configuration. Downloads must restrict HTTPS destinations, reject redirects and non-public DNS addresses, pin the validated DNS result, enforce byte/time limits, and send no provider authorization header. Only validated local binary media should reach FFmpeg; disable network protocols and playlist/container indirection.

Assembly creates a review candidate, not a released movie. Reinspect and hash inputs, compare them with approved immutable asset revisions, and verify the encoded output before recording it. Independent creative/QA review must bind to the exact output hash and timeline revision before the backend exposes a final release. Original soundtrack is preserved where present; silent clips receive silence. Generated dialogue/music/advanced VFX are separate future authorized production jobs, not simulated successes.
