# Creative Director — production workflow
Objective: define executable movie workflow and cinematic continuity requirements for the website.
Dependencies: coordinate data shapes with engineer t1q and production t1m. No movie brief has yet been submitted; do not assume an older film is assigned.
Deliverables: production state machine and approval gates; editable screenplay/scene/shot/character/environment/voice templates with stable IDs; prompt construction and continuity rules; storyboard requirements; independent visual/audio review criteria; one clearly labelled illustrative fixture if useful, never represented as generated media.
Acceptance: engineer can implement the workflow without ambiguous states; budget, creative and final QA gates explicit; revisions preserve history; character identity/costume/props/voice and camera direction traced per shot. Identify missing text-generation provider rather than claim template output is AI-generated.
Budget: $0; no paid generations, media uploads or deployment.
Output: docs/creative-workflow.md, templates/ as useful, tasks/creative.done.md with actual deliverables and review notes. Own only these paths. Notify t1j and engineer when available.
Git: use feature worktree after bootstrap, or deliver scoped files for integration while root remains uncommitted; do not switch shared branch or stage others' work.

Review revision (2026-12-04): detect duplicate IDs before dictionary/set conversion; add duplicate character and shot regression tests. Ensure malformed schema input yields validation errors rather than a reference-check traceback. Pin the jsonschema dependency for reproducibility. Executive Producer reran the existing 17 tests outside the sandbox: PASS; these additional uncovered cases must be addressed before acceptance.
