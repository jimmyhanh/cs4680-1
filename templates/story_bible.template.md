<!--
TEMPLATE: story_bible.md, rendered from characters.json, scenes.json (project, environments, props) and voices.
Rules: docs/creative-workflow.md §6. "Anchor" text is repeated verbatim in every prompt; changing it is a bible change
that marks dependent shots continuity_stale (§3.4). No real people's names or likenesses, no "looks like" wording.
-->

# Story bible: <Title> (PRJ-<SLUG>)

Rev <n> · Locked at gate P5: <yes/no, date, by>

## 1. Visual style

- **Look:** <e.g. photorealistic, 35mm film, soft halation>
- **Palette:** <name #HEX> · <name #HEX> · <name #HEX> (3–7 colours)
- **Contrast / grain / lens family:** <…> / <…> / <…>
- **Format:** <16:9>, <1920x1080>, <24> fps
- **Forbidden:** <no text or logos in frame, …>

## 2. Characters

### CHR-<NAME>: <Name>
- **Role:** protagonist | antagonist | supporting | minor | background
- **Identity:** age <range>; build <…>; height <…>; skin <…>; face <…>; eyes <…>; hair <…>; marks <…>
- **Anchor (verbatim, ≤ 40 words):** "<…>"
- **Personality:** <…>
- **Speech style:** <…>
- **Arc:** want <…> → need <…> → change <…>
- **Voice:** VOC-<NAME>
- **References:** REF-CHR-<NAME>-01 front · -02 three-quarter · -03 profile (neutral grey background, flat light). Status: none | uploaded | generated+approved

#### Costumes
| ID | Name | Anchor (verbatim, ≤ 30 words) | Damage/dirt state | Scenes |
|---|---|---|---|---|
| CST-<NAME>-01 | <…> | <…> | <…> | SC010, SC020 |

## 3. Voices

| ID | Character | Timbre | Pitch | Pace | Accent (described) | Range | Do not | Provider voice |
|---|---|---|---|---|---|---|---|---|
| VOC-<NAME> | CHR-<NAME> | <…> | <…> | <…> | <…> | <…> | <…> | not selected (no verified voice integration) |

## 4. Props

| ID | Name | Anchor | Owner | Hero | References |
|---|---|---|---|---|---|
| PRP-<NAME> | <…> | <…> | CHR-<NAME> | yes/no | REF-PRP-<NAME>-01 |

## 5. Environments

### ENV-<NAME>: <Name> (interior/exterior)
- **Anchor (verbatim, ≤ 40 words):** "<…>"
- **Fixed layout:** <where doors, windows and light sources are, so every angle agrees>
- **Palette:** <#HEX …>
- **Practical lights:** <…>
- **Time-of-day variants:** <…> · **Weather variants:** <…>

## 6. Continuity rules for this film

1. <e.g. Mara's right cuff is frayed in every scene.>
2. <e.g. The storm grows monotonically: rain only in SC010–SC030, rain + lightning from SC040.>
3. Screen direction: <who moves which way across the film's main axis>.
4. Lighting: <key side and temperature per environment/time>.
5. <Any prop hand or ownership rules.>

## 7. Change log

| Rev | Date | Entity | Change | Shots invalidated |
|---|---|---|---|---|
