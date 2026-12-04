# QA and DevOps Engineer — independent review and automation
Objective: establish tests/security/CI and independently review the actual website and media pipeline.
Dependencies: engineer t1q provides stack/build commands, production t1m provider pipeline, creative t1k acceptance workflow. Begin environment and repository permission checks now; no paid generation.
Deliverables: CI for lint/type checks/tests/build/security; secret/media hygiene; review checklist and automated regression coverage for auth, persistence, budget/attempt/idempotency controls, input validation, provider failure, SSRF/path traversal and review-gated output. Test real browser workflow when app exists. Verify GitHub auth and permissions via available connector; coordinate safe pushes/PRs without changing remote or disabling certificate checks. Independently review feature changes and report actionable findings.
Acceptance: actual reproducible test results and file-level review; no self-approval of your own changes (t1j reviews QA changes); no merge until independent review and required CI pass; deployment remains local only. If live credentials/media unavailable state exact unverified scope.
Budget: $0 initialization; no external hosting or paid generation.
Output: .github/workflows/, agreed tests/scripts, docs/quality-and-release.md, tasks/quality.done.md with findings, commands/results, commit/PR and readiness verdict.
Git: feature worktree after bootstrap. Do not overwrite app or other agent files. Coordinate empty repository initial branch/PR base limitation with t1j.
