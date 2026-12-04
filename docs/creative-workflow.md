# Creative production workflow

Owner: Creative Director (Herdr `t1k`). Status: specification v1, 2026-12-04.
Implemented by: Full-Stack Engineer (`t1q`) for state, storage and UI; Production Engineer (`t1m`) for provider submission and media.
Machine-readable contract: `templates/schemas/creative.schema.json` (JSON Schema draft 2020-12). Where this document and the schema disagree, the schema governs field names and this document governs behaviour. Report any conflict to `t1k`.

This document covers what the website must enforce so that a movie is one coherent film and not a set of unrelated clips. It does not choose a provider model and does not set prices.

---

## 1. Honesty rules

1. **No text-generation provider is configured.** The studio has no approved LLM or other text-generation integration, budget or credential. Screenplays, bibles and prompts are written by the Creative Director or the Owner through the editors and templates. The UI must not label them "AI-generated". If a text provider is added later, its output must be stored with `origin: "provider"`, the provider and model name, and the request ID, and it must pass the same human approval gates.
2. **Templates and fixtures are not media.** Nothing under `templates/` was produced by Higgsfield or any other generator. The fixture in `templates/fixtures/` carries `"illustrative": true` and the backend must refuse to import it as a real project unless an explicit "load example" action relabels it.
3. **Media is real or absent.** A shot has no thumbnail, frame or clip until the Production Engineer's pipeline has downloaded and verified a real provider output. Empty states read "Not generated", never a stock or placeholder image.
4. **Model capabilities are live facts.** Model names, allowed durations, resolutions, start/end-frame support and prices come from the Production Engineer's dated catalog check, never from this document.

---

## 2. Stable identifiers

IDs are assigned once, are never reused within a project, and never change, even when an entity is renamed, reordered or deleted (deleted entities become `status: "retired"`). Display order is a separate `order` field. IDs are uppercase ASCII and must match these patterns (also in the schema):

| Entity | Pattern | Example |
|---|---|---|
| Project | `^PRJ-[A-Z0-9]+(?:-[A-Z0-9]+)*$` | `PRJ-LIGHTHOUSE` |
| Character | `^CHR-[A-Z0-9]+(?:-[A-Z0-9]+)*$` | `CHR-MARA` |
| Costume | `^CST-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]{2}$` | `CST-MARA-01` |
| Prop | `^PRP-[A-Z0-9]+(?:-[A-Z0-9]+)*$` | `PRP-BRASS-KEY` |
| Environment | `^ENV-[A-Z0-9]+(?:-[A-Z0-9]+)*$` | `ENV-LAMP-ROOM` |
| Voice | `^VOC-[A-Z0-9]+(?:-[A-Z0-9]+)*$` | `VOC-MARA` |
| Scene | `^SC[0-9]{3}[A-Z]?$` | `SC010`, `SC015`, `SC015A` |
| Shot | `^SC[0-9]{3}[A-Z]?-SH[0-9]{3}[A-Z]?$` | `SC010-SH020` |
| Storyboard frame | `^SB-SC[0-9]{3}[A-Z]?-SH[0-9]{3}[A-Z]?-(START|END|KEY[0-9]{2})$` | `SB-SC010-SH020-START` |
| Reference image request | `^REF-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]{2}$` | `REF-CHR-MARA-01` |
| Generation attempt | `^SC[0-9]{3}[A-Z]?-SH[0-9]{3}[A-Z]?-T[0-9]{2}$` | `SC010-SH020-T01` |
| Review | `^RVW-[0-9]{4,}$` | `RVW-0007` |

- Scenes and shots are numbered in steps of 10 so that inserts (`SC015`) need no renumbering. A letter suffix is for further inserts.
- The server generates scene, shot, attempt and review IDs. Names in bible IDs (`CHR-MARA`) are proposed by the author, then frozen.
- A shot ID embeds its scene. If a shot moves to another scene, retire it and create a new shot with `derived_from` pointing at the old ID. Approved media is never silently re-parented.

---

## 3. Revisions and history

Every creative entity (project brief, screenplay, character, costume, prop, environment, voice, scene, shot, storyboard frame, prompt package) carries:

- `rev`: an integer starting at 1, incremented on every saved change.
- `history`: append-only list of `{rev, at, by, summary, snapshot_ref}`. `snapshot_ref` points to the full stored prior version. The backend keeps every prior version; it never overwrites one.
- `lock`: `null` or `{locked_at, locked_by, gate}`.

Rules:
1. Saving a locked entity is rejected with a message naming the gate that locked it.
2. **Reopen:** an approver may unlock an entity with a required reason. Reopening records a history entry and runs downstream invalidation (rule 4).
3. Edits use optimistic concurrency. The client sends the `rev` it edited, and the server rejects the save if the stored `rev` differs, so two editors cannot overwrite each other.
4. **Downstream invalidation.** When a bible entity, scene or shot changes after shots depend on it, each dependent shot is marked `continuity_stale: true` with the changed ID and rev. A stale shot cannot pass the creative gate until it is re-reviewed or its prompt package is rebuilt. Approved media stays in history with its original prompt rev. It is never deleted, only superseded.
   - Character, costume, prop, environment and voice changes affect every shot that lists that ID.
   - Scene changes (time of day, environment, wardrobe, action) affect that scene's shots.
   - Screenplay changes after `screenplay_locked` require reopening, and the reopen lists which scenes changed.
5. Every approval or rejection records `{approver, role, at, entity_id, entity_rev, decision, notes}` and approves that exact rev only.

---

## 4. Project state machine

Approver roles: `owner` (Studio Owner, final authority), `executive_producer`, `creative_director`, `qa`. In a single-user local install the Owner holds every role, but the UI still records which role each approval was made in. Gates marked **Owner** cannot be delegated.

| # | From | To | Guard (all must hold) | Approver |
|---|---|---|---|---|
| P1 | — | `draft` | Brief created with title, runtime target, genre, audience, visual style | any |
| P2 | `draft` | `brief_approved` | Brief complete; `budget_ceiling` set (may be 0) | **Owner** |
| P3 | `brief_approved` | `screenplay_draft` | Logline and synopsis present | creative_director |
| P4 | `screenplay_draft` | `screenplay_locked` | Every scene has an ID, heading, environment and characters; total estimated runtime within ±15% of target | creative_director + **Owner** |
| P5 | `screenplay_locked` | `bible_locked` | Every character, costume, prop, environment and voice referenced in the scenes exists and passes the §6 completeness checks | creative_director |
| P6 | `bible_locked` | `shotlist_locked` | Every scene has ≥1 shot; every shot has a camera block, continuity links and a duration; summed shot durations within ±10% of runtime target | creative_director |
| P7 | `shotlist_locked` | `storyboard_approved` | Every shot has a storyboard frame or written board (§8) and a prompt package at `prompt_ready` | creative_director + **Owner** |
| P8 | `storyboard_approved` | `budget_requested` | Generation estimate (§10) attached, priced from the dated live catalog | executive_producer |
| P9 | `budget_requested` | `budget_approved` | Owner approves an amount ≥ the reserved estimate, or approves a smaller pilot subset | **Owner** |
| P10 | `budget_approved` | `in_generation` | Production pipeline reports credentials and catalog verified | executive_producer |
| P11 | `in_generation` | `dailies_review` | ≥1 shot reached `media_verified` (dailies run alongside generation) | automatic |
| P12 | `dailies_review` | `rough_cut` | Every non-retired shot `approved`; assembly is a playable file verified by the pipeline | creative_director |
| P13 | `rough_cut` | `picture_lock` | Rough-cut review (§11.3) has no open critical or major findings | creative_director + **Owner** |
| P14 | `picture_lock` | `final_qa` | Final mix, subtitles, titles and credits rendered and verified | executive_producer |
| P15 | `final_qa` | `released` | QA review of the full export passes (§11.4); Owner approves release | qa + **Owner** |

Side states:
- `on_hold`: reachable from any state with a reason; resumes to the exact prior state.
- `cancelled`: terminal. Cancelling releases unspent budget reservations, and history is kept.
- **Backward moves** are allowed only through the reopen rule (§3.2), back to the earliest state whose artifact changed, for example `shotlist_locked` → `screenplay_draft`. Spend already made stays recorded, and the budget gate (P9) must be passed again if the new estimate exceeds the remaining approved budget.
- `in_generation` and `dailies_review` interleave. A shot may be in review while others are still generating.

**Budget gate invariant.** No generation request may be submitted unless the project is in `in_generation` or `dailies_review` and the central budget service has reserved the attempt's cost. With the initial budget of 0, every submission is rejected, by design.

---

## 5. Shot state machine

| From | To | Guard | Actor |
|---|---|---|---|
| — | `planned` | Shot created in the shot list | creative_director |
| `planned` | `prompt_ready` | Prompt package built (§7) and validated against the dated model schema by the pipeline | creative_director (build), pipeline (validate) |
| `prompt_ready` | `budget_reserved` | Project in `in_generation`/`dailies_review`; budget service reserves cost of next attempt; attempt count < `max_attempts` | pipeline |
| `budget_reserved` | `submitted` | Provider accepted the request; request ID persisted **before** the state change is acknowledged | pipeline |
| `submitted` | `provider_complete` | Provider reports success with output reference | pipeline |
| `submitted` | `provider_failed` | Provider reports failure (reservation released or reconciled per pipeline rules) | pipeline |
| `submitted` | `needs_reconciliation` | Network or ambiguous error; **never auto-resubmitted**, reconciled by status lookup or by a human | pipeline |
| `provider_complete` | `media_verified` | Downloaded, checksummed, probed: duration, dimensions, fps, codec match the shot spec within tolerance | pipeline |
| `media_verified` | `creative_review` | Automatic | — |
| `creative_review` | `approved` | Review (§11.1) passes with no critical/major findings | creative_director |
| `creative_review` | `revision_requested` | Review lists precise revision instructions (§11.2) | creative_director |
| `creative_review` | `rejected` | Shot concept unusable; requires shot-list change | creative_director |
| `revision_requested` | `prompt_ready` | Prompt package rebuilt at new rev with the revision applied | creative_director |
| `provider_failed` | `prompt_ready` | Human decides to retry (counts toward `max_attempts`) | creative_director |
| `approved` | `creative_review` | Upstream change set `continuity_stale` | automatic |

- **Attempts.** Each submission is a new attempt ID (`…-T01`, `…-T02`) holding the prompt package rev, model, parameters, request ID, cost reserved and cost actual (when the provider returns it), and output. Attempts are never deleted. The approved attempt is referenced by `approved_attempt_id`.
- **`max_attempts`** defaults to 3 per shot per approved budget and is editable only by the Owner.
- **Idempotency key** = `project_id + shot_id + attempt_id + prompt_rev`. The pipeline owns enforcement, and this key is the creative contract for it.

---

## 6. Bible and continuity rules

### 6.1 Characters (`CHR-*`)
Required before `bible_locked`:
- `identity`: apparent age range, build, height class, skin tone, face shape, eyes, hair (colour, length, style), distinguishing marks. Use concrete visual terms only, not prose about personality.
- `anchor_description`: one canonical sentence of ≤ 40 words that every prompt including this character repeats **verbatim**. Changing it is a bible change and invalidates dependent shots.
- `personality`, `voice_id`, `arc` (want, need, change across acts).
- `reference_requests`: at least a front, a three-quarter and a profile view request (§9). Once real reference images exist and are approved, their asset IDs are attached and used as image references on every shot that supports them.
- **No real people.** No real person's name or likeness, and no celebrity "lookalike" wording.

### 6.2 Costumes (`CST-*`)
- Belong to one character. Each has `anchor_description` (≤ 30 words: garments, colours as palette names or hex, materials, wear and damage state) and `props_worn`.
- Each scene's `wardrobe` maps every present character to exactly one costume. Changes within a scene need a written story reason.
- **Damage and dirt are continuous.** A torn sleeve in SC030 stays torn in later scenes unless a scene shows a change. Track it as a new costume (`CST-MARA-02`) rather than as free text.

### 6.3 Props (`PRP-*`)
- `anchor_description`, `owner_character` (optional), `hero` (bool). Hero props need reference requests.
- Each shot lists visible props and the hand holding each one (`left`, `right`, `none`). A hand change between adjacent shots of the same moment is a continuity error unless the action shows it.

### 6.4 Environments (`ENV-*`)
- `anchor_description` (≤ 40 words), `layout_notes` (fixed geography: where doors, windows and light sources are), `palette`, `practical_lights`, `time_of_day_variants`, `weather_variants`.
- Each scene fixes `environment_id`, `time_of_day`, `weather` and `continuity_state` (for example "storm has started, lamp lit"). Every shot inherits these and may not override them.

### 6.5 Voices (`VOC-*`)
- `character_id`, `timbre`, `pitch`, `pace`, `accent` (described, not imitating a real person), `emotional_range`, `do_not` (for example "no vocal fry").
- Voice provider and model are not selected yet. `provider_voice_ref` stays null until the Production Engineer verifies a voice integration. Dialogue lines in scenes reference `voice_id` so that casting can change without touching the screenplay.

### 6.6 Cinematic style (project level)
`style` block: `look` (for example "photorealistic, 35mm film, soft halation"), `palette` (5–7 named colours with hex values), `contrast`, `grain`, `aspect_ratio`, `fps`, `resolution`, `lens_family`, `forbidden` (for example "no lens flares, no text in frame, no logos"). Copied into every prompt package (§7).

### 6.7 Narrative and camera continuity
Checked per shot by the review rubric (§11.1):
1. **180° rule**: each scene records the `axis` (a description of the line of action). Shots record `screen_direction` (`L>R`, `R>L`, `toward`, `away`, `static`). Crossing the axis requires `axis_break_reason`.
2. **Eyelines**: in dialogue coverage, each shot names the eyeline target (character ID or object) and its side of frame.
3. **Lighting direction**: key-light side and colour temperature are fixed per scene from the environment's practical lights. A shot may differ only with a note.
4. **Action matching**: consecutive shots of one continuous action record `match_from` (previous shot ID) and the action beat they cut on.
5. **Time-of-day monotonicity** within a scene.
6. **Story logic**: each scene states `purpose` (what changes) and `story_beat` (act and beat ID). A scene without a change is flagged in review.

---

## 7. Prompt construction

A **prompt package** is built from data, never hand-typed in isolation. The server assembles it deterministically from the shot and its linked bible entities, so the same inputs always give the same text, and the package stores its inputs' IDs and revs.

Assembly order for a video or image prompt (each section stripped of trailing punctuation, sections joined with ". ", final "."; empty sections omitted; constraints never join the positive prompt):

1. **Shot framing**: `{framing} {angle} shot, {lens_mm}mm lens, {movement}`.
2. **Subject**: for each character in frame, in frame order: character `anchor_description` + costume `anchor_description` + visible hero props.
3. **Action**: shot `action` (present tense, one continuous action, ≤ 35 words; one beat per shot).
4. **Performance**: shot `performance` (expression and physicality, ≤ 20 words).
5. **Environment**: environment `anchor_description` + scene `time_of_day`, `weather`, `continuity_state`.
6. **Lighting**: shot `lighting` (key side, quality, colour temperature, practicals).
7. **Style**: project `style.look`, palette names, grain and contrast.
8. **Constraints** (sent as `negative_prompt`): project `style.forbidden` + shot `negative` (only where the model schema has a negative-prompt field; otherwise omitted, not merged into the positive prompt).

Rules:
- Dialogue text is **never** put in a video prompt unless the pipeline has verified that the chosen model supports audio or speech and the Owner has approved generated speech. Otherwise dialogue goes to the voice track (§6.5) and the video prompt describes "speaking" only.
- One shot = one action beat = one generation. If the planned `duration_s` exceeds the model's maximum allowed duration (from the live schema), split the shot into new shot IDs at the creative stage. The pipeline does not stitch silently.
- **Start and end frames.** If the live schema supports image-to-video with first or last frames, the shot lists `start_frame` and `end_frame` storyboard IDs (§8). Use the approved end frame of shot N as the start frame of shot N+1 only when `match_from` says the cut is continuous.
- **References.** Approved character and environment reference assets are attached as image references where the model supports them. Use the same reference asset across the whole film unless the bible changes.
- **Model selection.** The shot records `generation_kind` (`text_to_image`, `image_to_video`, `text_to_video`) and `requirements` (for example `needs_start_frame`, `needs_end_frame`, `needs_audio`, `max_duration_s`). The pipeline picks the cheapest verified model meeting the requirements from the dated catalog, unless the creative director pins `preferred_model`, which must exist in that catalog. Parameters are validated against the model's live input schema. Unknown parameters are rejected, not dropped.
- **Integrity check scope.** Validation compares only the **latest** prompt package of each shot with a fresh assembly, and only while every input it records (`inputs[].rev`) is still current. Older `prompt_rev`s are history and are never re-checked. A latest package whose inputs have moved on is *stale*: the shot is `continuity_stale` and the package must be rebuilt. Staleness must never block the rebuild that resolves it. Staleness means an input's recorded rev is *older* than current. An input ID that does not exist, an input rev *newer* than current, or a package whose target (shot, storyboard frame or reference request) does not exist is an integrity error for every package, history included, and is never treated as stale.
- **Length.** If the assembled prompt exceeds the model's prompt limit, the build fails with the overflowing sections named. It is never truncated silently.
- **Safety.** No real people, trademarks, logos or copyrighted characters. Prompts are checked against a deny-list and the bible's `forbidden` list before `prompt_ready`.

---

## 8. Storyboards

Every shot must have, before P7:
- **Written board** (always required): `composition` (subject placement by thirds or centre, foreground/midground/background), `camera` (from the camera block), `movement_path` (start → end), `key_pose_start`, `key_pose_end`, `transition_in`/`transition_out` (cut, match cut, dissolve, J-cut, L-cut).
- **Frame images** (optional until budget exists): `SB-…-START`, `SB-…-END`, optional `KEY01…`. Each frame records `source`:
  - `owner_upload`: an image the Owner uploaded (rights confirmed by checkbox).
  - `generated`: a verified pipeline attempt ID.
  - `none`: not yet produced. The UI shows "Not generated".
- The storyboard viewer plays shots in screenplay order with planned durations, so pacing can be judged before any spend. Animatic export is a later pipeline feature.
- Image frames needed only for planning are budgeted separately from final video in the estimate (§10).

---

## 9. Reference image requests

A reference request (`REF-*`) specifies what the pipeline must generate or what the Owner must upload. It has `target_id` (character, costume, prop or environment), `view` (front, three-quarter, profile, full-body, wide, detail), `background` (neutral grey for characters, so the subject can be reused), `lighting` (flat, even studio lighting for characters; the canonical time of day for environments) and the assembled prompt (anchor + view + background). Approved reference assets are locked with the bible. Changing them invalidates dependent shots (§3.4).

---

## 10. Generation estimate (budget request)

The estimate is computed, not typed in:

```
for each shot not retired:
    units      = 1 generation of generation_kind at planned duration/resolution
    unit_cost  = price from the dated catalog snapshot for the selected model+params
    expected   = unit_cost × expected_attempts      (default 2)
    ceiling    = unit_cost × max_attempts           (default 3)
plus reference images (REF-*) and storyboard frames, same formula
total_expected, total_ceiling, catalog_snapshot_date, currency/credit unit
```

- If any price is unknown (catalog does not state it), the estimate shows `unknown` for that line and the total is marked **incomplete**. P9 cannot be approved with incomplete lines unless the Owner explicitly approves a capped amount for them.
- The estimate offers a **pilot subset**: the shots and references of one scene. The Owner can approve the pilot first to test continuity before committing the full budget.

---

## 11. Review criteria

Every finding records: `project_id`, `scene_id`, `shot_id`, `attempt_id`, timestamp or range, `severity` (`critical` | `major` | `minor`), `category`, observed defect, evidence (frame time or screenshot asset ID), and requested correction. This matches `docs/quality-and-release.md`.

### 11.1 Shot review rubric (dailies)

Each criterion is pass/fail with a note. Any critical or major fail blocks approval.

| Category | Criterion | Default severity if failed |
|---|---|---|
| identity | Each character matches anchor and reference: face, hair, age, build | critical |
| wardrobe | Costume matches scene wardrobe: garments, colours, damage state | major |
| props | Hero props present, correct, correct hand | major |
| environment | Matches environment anchor, layout, time of day, weather | major |
| camera | Framing, angle, lens feel and movement as specified | major |
| direction | Screen direction, axis, eyeline as specified | major |
| lighting | Key side and colour temperature as in the scene | minor (major if it breaks a cut) |
| performance | Expression and action read as intended; one clear beat | major |
| artifacts | No morphing faces, extra limbs or fingers, melting objects, flicker, text or watermarks | critical |
| style | Palette, grain and contrast consistent with project style | minor |
| technical | Duration, resolution and fps match spec (pipeline verified) | critical |
| story | Shot does its job in the scene: the beat is legible without dialogue | major |

### 11.2 Revision instructions
A `revision_requested` decision must contain at least one finding plus a **concrete change**: which prompt section changes and how, which reference to add or swap, which parameter (seed, duration, start frame) changes, or "split shot". "Make it better" is rejected by validation (minimum 15 characters, and it must name a prompt section or parameter).

### 11.3 Rough-cut review
Played end to end at real speed, and again with notes:
- **Pacing**: per-scene planned vs actual duration; shots that outstay their beat; act-break timing against the story structure.
- **Continuity across cuts**: identity, wardrobe, props, lighting jumps, axis crossings, jump cuts.
- **Emotional arc**: does each scene's `purpose` land; are the character arcs visible.
- **Sound**: dialogue intelligibility, voice consistency per `VOC-*`, music and effects balance, silence used deliberately.
- **Recommendations** are entered as findings with corrections: trim, reorder, regenerate a shot (→ `revision_requested`), add an insert shot (→ new shot ID, back through P6/P7 for that shot only).

### 11.4 Final QA (independent)
Performed by `qa`, not by the creative director. Full playback of the export, plus metadata inspection (duration, dimensions, fps, codecs, audio streams), subtitle timing and spelling, titles and credits accuracy (credits list every provider and model actually used and any licensed music), and loudness. Release (P15) requires QA pass + Owner approval of that exact export checksum.

---

## 12. Deliverables per project and backend registration

Each project workspace holds these creative deliverables. The backend stores them as structured records; the files are exports and imports of those records.

| File | Source of truth | Template |
|---|---|---|
| `screenplay.md` | screenplay record (scene headings carry scene IDs) | `templates/screenplay.template.md` |
| `story_bible.md` | rendered from characters, costumes, props, environments, voices, style | `templates/story_bible.template.md` |
| `characters.json` | characters + costumes + voices | `templates/characters.template.json` |
| `scenes.json` | scenes + environments + props | `templates/scenes.template.json` |
| `shot_list.json` | shots | `templates/shot_list.template.json` |
| `storyboard_manifest.json` | storyboard frames + reference requests | `templates/storyboard_manifest.template.json` |
| `higgsfield_prompts.json` | prompt packages (model fields filled only after catalog verification) | `templates/higgsfield_prompts.template.json` |
| `creative_review.md` | reviews and findings | `templates/creative_review.template.md` |

Import must validate against `templates/schemas/creative.schema.json`, reject unknown ID patterns and dangling references (for example a shot referencing a `CST-*` not in the bible), and report every error with its JSON path. Export must round-trip: export → import → export gives an identical result.

Reference implementation: `templates/tools/creative_tools.py` (schema + cross-file + continuity checks and the §7 `assemble_prompt`), with tests in `templates/tools/test_creative_tools.py`. The backend's prompt builder must reproduce the fixture's stored `sections` and `prompt` byte for byte.

Screenplay ↔ scene link: each scene heading in `screenplay.md` ends with the scene ID in brackets, for example `INT. LAMP ROOM - NIGHT [SC010]`. The importer matches scene records on that ID, not on heading text.

---

## 13. Open items for other departments

- `t1q`: mirror the schema in Zod; enforce the §4 and §5 guards server-side, not only in the UI; history storage and reopen; import/export validation.
- `t1m`: dated catalog snapshot feeding §7 model selection and §10 prices; idempotency key from §5; verification tolerances for `media_verified`.
- `t1r`: tests for state guards, ID patterns, invalidation and the no-auto-resubmit rule; independent final QA (§11.4).
- `t1j` / Owner: choose whether to add a text-generation provider (§1.1); approve `max_attempts` default; first real project brief.
