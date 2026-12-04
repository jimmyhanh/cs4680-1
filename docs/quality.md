# Application quality gate

QA owner: Herdr t1r. Full-stack owner: t1q. Independent reviewer of QA changes: Executive Producer t1j. Repository: jimmyhanh/cs4680-1 only.

## Agreed application contract

Node 22 (package engine >=22.13), TypeScript 5.9, Fastify 5, React 19/Vite, SQLite via node:sqlite, Zod, Vitest, ESLint. Reproduce with `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and `npm audit --audit-level=high`. Audit includes build dependencies because they execute during CI. `npm start` must serve a healthy `/api/health`; startup and browser verification require the completed app and configured owner credentials.

Application CI intentionally fails if package files or scripts are missing. Integrate this workflow with the application before merging. Do not waive failed checks because this bootstrap lacks application files. Actions use immutable SHAs, read-only permissions, no persisted checkout credentials, and bounded run times. No provider secrets are supplied; generation is disabled. Dependabot proposes dependency and action updates for review.

Require `Application checks`, `Dependency security`, and `repository-safety` once those checks exist. Confirm exact GitHub check names before configuring branch protection. See `quality-and-release.md` for independent review and rollback policy. No CI result is claimed until a real run completes.

## Independent regression acceptance

Record reviewed commit, command, output, and disposition for each category:

| Category | Required negative and positive evidence |
| --- | --- |
| Authentication | Protected routes reject unauthenticated access; wrong passwords fail; valid login works; logout/expiry revoke sessions; CSRF/origin handling for state changes |
| Persistence | Projects, continuity bible, shots and jobs survive restart; malformed input fails without partial writes |
| Spending | Zero budget and disabled mode prohibit submission; concurrent reservations cannot exceed cap; attempt limits persist across restart |
| Idempotency | Repeated key does not submit twice; incompatible reuse rejects; duplicate active intent blocks; ambiguous network failure never automatically resubmits |
| Provider security | URLs and redirects cannot reach local/private networks; credentials are never forwarded to untrusted hosts; invalid provider responses fail safely |
| File/process safety | Traversal and symlink escape fail; media routes stay inside media root; process arguments are passed without a shell; inputs cannot inject commands |
| Review gates | Unverified/mock/unapproved assets cannot become approved final exports; changing accepted content invalidates approval |
| Runtime | Production build starts; health and owner workflow work in browser; shutdown is clean; no paid calls |

## Current review readiness

As of initial CI preparation, the engineer worktree contains partial config/schema/domain code but no review-ready application commit. Findings are preliminary until confirmed against a fixed SHA. No application approval or movie approval granted.

## GitHub access and bootstrap

Connector authentication succeeded as jimmyhanh with admin/push access. Elevated `gh auth status` succeeds; the earlier sandbox failure was environmental. `git -c http.sslBackend=schannel ls-remote origin` succeeds with normal Windows certificate verification. Never use sslVerify=false. Verify the exact origin push URL before each push.

For an empty repository, either establish the independently reviewed bootstrap as main with the Executive Producer's documented initial-base decision, or establish an approved empty main commit and replay QA changes on a feature branch. No initial PR can compare against a nonexistent base. The Executive Producer owns this decision; QA must not switch the shared root branch. All later changes require reviewed PRs and passing checks.
