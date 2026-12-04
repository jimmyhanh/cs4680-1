# AI Cinema Studio

The Studio Owner has final authority. Executive Producer: Herdr t1j.
Only authorized repository: https://github.com/jimmyhanh/cs4680-1.git.
Read your task sheet before work. Do not overwrite another agent's changes.
Use isolated feature branches/worktrees for concurrent code changes. Coordinate initial root commit with Executive Producer. Verify remote before every push. Never force-push, bypass protections, or merge unreviewed code. Run tests, lint, type checks, security checks and production builds; report actual results only.

## Coordination
Installed CLI: `hc` (herdr-core 0.1.23). Locate the executable through PATH or the local Herdr installation; configure its absolute path in the server environment when needed.
Use its --help and --skill, then get/ls, label, send, and wait as documented. Older `herdr` is not on PATH. Commands may require sandbox approval. Never send into an approval prompt or bypass it. Do not start duplicate agents.
Executive Producer t1j; Full-Stack Engineer t1q; Creative Director t1k; Production Engineer t1m; QA/DevOps t1r.
Write tasks/ROLE.done.md with deliverables, verification, blockers and commits, then notify t1j through hc send.
Commit completion reports with the feature they describe; keep transient runtime state and media out of Git. Executive Producer changes require independent review by another department.

## Product and safety
Build a real local-first movie studio website with persistent backend, projects, screenplay workflow, continuity bibles, shot planning/storyboards, controlled Higgsfield jobs, review and downloadable final media. Clearly label unavailable integrations and unverified results.
All paid generation must pass through one backend service. Initialization budget is ZERO. Credentials belong only in server environment or approved secret stores. Never commit secrets, private media, databases, or generated movies. Commit only placeholder .env.example. No external deployment or media upload without Owner authorization.
Enforce approved budgets, attempt limits and idempotency; ambiguous provider submission failures must not be automatically resubmitted. Dynamically verify official provider models and schemas. No invented endpoints or results. Verify media and require independent review before calling movies complete.

## Ownership
engineer: app/backend and dependency manifests; production: agreed provider/media modules and integration docs; creative: workflow/templates/docs; quality: CI/security/tests/reviews. Executive Producer owns task assignments and studio registry. Agree module boundaries with engineer before writing overlapping files. All agents may report review findings; only assigned owners fix their files unless reassigned.
