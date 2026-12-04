"""Reference checks for the creative data contract (docs/creative-workflow.md).

Usage:
  python templates/tools/creative_tools.py validate <file.json> [...]   # all files of ONE project; merged for reference checks
  python templates/tools/creative_tools.py build-templates   # regenerates templates/*.template.json

This is a reference implementation for the backend (t1q) to mirror; it does not
call any provider and does not generate media or text.
"""
from __future__ import annotations

import copy
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
SCHEMA_PATH = ROOT / "schemas" / "creative.schema.json"
FIXTURE_PATH = ROOT / "fixtures" / "illustrative-project.json"


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def schema_errors(bundle):
    try:
        import jsonschema
    except ImportError:
        return ["jsonschema not installed: schema validation skipped (pip install jsonschema)"]
    validator = jsonschema.Draft202012Validator(load(SCHEMA_PATH))
    return [f"schema: /{'/'.join(map(str, e.absolute_path))}: {e.message}"
            for e in sorted(validator.iter_errors(bundle), key=lambda e: list(map(str, e.absolute_path)))]


def costumes_of(bundle):
    return [c for ch in bundle.get("characters", []) for c in ch.get("costumes", [])]


def raw_ids(bundle):
    """Every declared ID with where it was declared, read from the raw arrays (before any dict/set)."""
    sb = bundle.get("storyboard", {})
    groups = {
        "characters": bundle.get("characters", []),
        "costumes": costumes_of(bundle),
        "voices": bundle.get("voices", []),
        "props": bundle.get("props", []),
        "environments": bundle.get("environments", []),
        "scenes": bundle.get("scenes", []),
        "shots": bundle.get("shots", []),
        "storyboard.frames": sb.get("frames", []),
        "reference_requests": [r for k in ("characters", "props", "environments") for e in bundle.get(k, [])
                               for r in e.get("reference_requests", [])]
                              + [r for c in costumes_of(bundle) for r in c.get("reference_requests", [])]
                              + sb.get("reference_requests", []),
        "reviews": bundle.get("reviews", []),
    }
    return [(item["id"], group) for group, items in groups.items() for item in items]


def duplicate_errors(bundle):
    errs = []
    seen = {}
    for ident, group in raw_ids(bundle):
        seen.setdefault(ident, []).append(group)
    errs += [f"duplicate id {i} ({', '.join(g)})" for i, g in sorted(seen.items()) if len(g) > 1]
    boards = [wb["shot_id"] for wb in bundle.get("storyboard", {}).get("written_boards", [])]
    errs += [f"duplicate written board for {s}" for s in sorted({s for s in boards if boards.count(s) > 1})]
    pkgs = [(p["shot_id"], p["prompt_rev"]) for p in bundle.get("prompts", [])]
    errs += [f"duplicate prompt package {s} rev {r}" for s, r in sorted({k for k in pkgs if pkgs.count(k) > 1})]
    return errs


def validate_bundle(bundle):
    """Schema first; dependent reference checks run only on schema-valid input and never crash."""
    errs = schema_errors(bundle)
    if errs:
        return errs + ["reference/continuity checks skipped until schema errors are fixed"]
    return safe_reference_errors(bundle)


def safe_reference_errors(bundle):
    try:
        return reference_errors(bundle)
    except (KeyError, TypeError, AttributeError, ValueError, StopIteration) as exc:
        return [f"malformed bundle, reference checks aborted: {type(exc).__name__}: {exc}"]


def reference_errors(bundle):
    """Dangling references and continuity rules the schema cannot express. Assumes schema-valid input."""
    errs = duplicate_errors(bundle)
    chars = {c["id"]: c for c in bundle.get("characters", [])}
    costumes = {c["id"]: c for c in costumes_of(bundle)}
    voices = {v["id"] for v in bundle.get("voices", [])}
    props = {p["id"] for p in bundle.get("props", [])}
    envs = {e["id"] for e in bundle.get("environments", [])}
    scenes = {s["id"]: s for s in bundle.get("scenes", [])}
    shots = {s["id"]: s for s in bundle.get("shots", [])}
    frames = {f["id"] for f in bundle.get("storyboard", {}).get("frames", [])}

    def need(ref, pool, where):
        if ref is not None and ref not in pool:
            errs.append(f"{where}: unknown reference {ref}")

    for cid, c in chars.items():
        need(c.get("voice_id"), voices, cid)
        for cst in c.get("costumes", []):
            if cst["character_id"] != cid:
                errs.append(f"{cst['id']}: character_id {cst['character_id']} but nested under {cid}")
    for v in bundle.get("voices", []):
        need(v["character_id"], chars, v["id"])

    for sid, s in scenes.items():
        need(s["environment_id"], envs, sid)
        for ch in s["characters"]:
            need(ch, chars, sid)
            if ch not in s["wardrobe"]:
                errs.append(f"{sid}: character {ch} has no wardrobe entry")
        for ch, cst in s["wardrobe"].items():
            need(cst, costumes, sid)
            if cst in costumes and costumes[cst]["character_id"] != ch:
                errs.append(f"{sid}: {cst} belongs to {costumes[cst]['character_id']}, not {ch}")
        for p in s.get("props", []):
            need(p, props, sid)
        for i, line in enumerate(s.get("dialogue", [])):
            need(line["character_id"], chars, f"{sid}.dialogue[{i}]")
            need(line["voice_id"], voices, f"{sid}.dialogue[{i}]")

    for shid, sh in shots.items():
        sc = scenes.get(sh["scene_id"])
        if sc is None:
            errs.append(f"{shid}: unknown scene {sh['scene_id']}")
            continue
        if not shid.startswith(sh["scene_id"] + "-"):
            errs.append(f"{shid}: id does not embed scene {sh['scene_id']}")
        if sh["environment_id"] != sc["environment_id"]:
            errs.append(f"{shid}: environment {sh['environment_id']} differs from scene {sc['environment_id']}")
        for c in sh["characters"]:
            if c["character_id"] not in sc["characters"]:
                errs.append(f"{shid}: {c['character_id']} not in scene {sc['id']}")
            elif sc["wardrobe"].get(c["character_id"]) not in sh["costumes"]:
                errs.append(f"{shid}: costume for {c['character_id']} must be {sc['wardrobe'].get(c['character_id'])}")
        for cst in sh["costumes"]:
            need(cst, costumes, shid)
        for p in sh["props"]:
            need(p["prop_id"], props, shid)
            need(p.get("held_by"), chars, shid)
        for v in sh.get("voice_ids", []):
            need(v, voices, shid)
        for i in sh.get("dialogue_refs", []):
            if i >= len(sc.get("dialogue", [])):
                errs.append(f"{shid}: dialogue_refs index {i} out of range")
        need(sh.get("match_from"), shots, shid)
        for key in ("start_frame", "end_frame"):
            need(sh.get(key), frames, shid)
        cam = sh["camera"]
        req = sh.get("requirements", {})
        if req.get("max_duration_s") and cam["duration_s"] > req["max_duration_s"]:
            errs.append(f"{shid}: duration {cam['duration_s']}s exceeds max {req['max_duration_s']}s; split the shot")
        if req.get("needs_start_frame") and not sh.get("start_frame"):
            errs.append(f"{shid}: needs_start_frame but no start_frame")
        if req.get("needs_end_frame") and not sh.get("end_frame"):
            errs.append(f"{shid}: needs_end_frame but no end_frame")

    for f in bundle.get("storyboard", {}).get("frames", []):
        need(f["shot_id"], shots, f["id"])
        if not f["id"].startswith(f"SB-{f['shot_id']}-"):
            errs.append(f"{f['id']}: id does not embed shot {f['shot_id']}")
        if f["source"] == "owner_upload" and not f.get("rights_confirmed"):
            errs.append(f"{f['id']}: owner upload without rights_confirmed")
        if f["source"] != "none" and not f.get("asset_id"):
            errs.append(f"{f['id']}: source {f['source']} without asset_id")
        if f["source"] == "none" and f.get("approved"):
            errs.append(f"{f['id']}: cannot approve a frame that does not exist")
    for wb in bundle.get("storyboard", {}).get("written_boards", []):
        need(wb["shot_id"], shots, "written_board")

    proj = bundle.get("project")
    if proj and bundle.get("project_id") != proj["id"]:
        errs.append("project_id does not match project.id")
    if proj and scenes:
        total = sum(s["est_duration_s"] for s in scenes.values() if s.get("status", "active") == "active")
        if abs(total - proj["runtime_target_s"]) > 0.15 * proj["runtime_target_s"]:
            errs.append(f"scene runtime {total}s outside ±15% of target {proj['runtime_target_s']}s (gate P4)")
    if proj and shots:
        total = sum(s["camera"]["duration_s"] for s in shots.values() if s.get("status", "active") == "active")
        if abs(total - proj["runtime_target_s"]) > 0.10 * proj["runtime_target_s"]:
            errs.append(f"shot runtime {total}s outside ±10% of target {proj['runtime_target_s']}s (gate P6)")

    if errs:  # prompt reassembly needs every reference to resolve
        if bundle.get("prompts"):
            errs.append("prompt packages not checked until reference errors are fixed")
        return errs
    errs += prompt_errors(bundle, shots)
    return errs


def current_revs(bundle):
    revs = {}
    for coll in ("characters", "voices", "props", "environments", "scenes", "shots"):
        for e in bundle.get(coll, []):
            revs[e["id"]] = e.get("rev")
    for c in costumes_of(bundle):
        revs[c["id"]] = c.get("rev")
    return revs


def prompt_errors(bundle, shots):
    """§7 integrity of prompt packages.

    Every package (history included) must target an existing shot, storyboard frame or reference
    request, and every recorded input must name an existing entity at a rev no newer than its
    current rev. Unknown IDs and future revs are errors: they are not history, and they must never
    reach the stale skip below.

    Only the latest package per shot is compared with a fresh assembly, and only while all its
    inputs are at their current rev. Older prompt_revs are history (§3). A latest package whose
    inputs are older than current is stale (§3.4, rebuild required), which must not block the rebuild.
    """
    if "project" not in bundle:
        return []
    errs = []
    revs = current_revs(bundle)
    sb = bundle.get("storyboard", {})
    targets = set(shots) | {f["id"] for f in sb.get("frames", [])} | {i for i, g in raw_ids(bundle) if g == "reference_requests"}
    latest = {}
    for pk in bundle.get("prompts", []):
        where = f"prompt for {pk['shot_id']} rev {pk['prompt_rev']}"
        if pk["shot_id"] not in targets:
            errs.append(f"{where}: unknown target {pk['shot_id']}")
        for inp in pk.get("inputs", []):
            if inp["entity_id"] not in revs:
                errs.append(f"{where}: unknown input reference {inp['entity_id']}")
            elif revs[inp["entity_id"]] is not None and inp["rev"] > revs[inp["entity_id"]]:
                errs.append(f"{where}: input {inp['entity_id']} rev {inp['rev']} is newer than current rev {revs[inp['entity_id']]}")
        if pk["shot_id"] in shots and pk["prompt_rev"] >= latest.get(pk["shot_id"], {}).get("prompt_rev", 0):
            latest[pk["shot_id"]] = pk
    if errs:
        return errs
    for shot_id, pk in sorted(latest.items()):
        if any(inp["rev"] < revs[inp["entity_id"]] for inp in pk.get("inputs", []) if revs[inp["entity_id"]] is not None):
            continue  # stale: rebuild required, not an integrity error
        expected = assemble_prompt(bundle, shots[shot_id])
        if pk["sections"] != expected["sections"] or pk["prompt"] != expected["prompt"]:
            errs.append(f"prompt for {shot_id} rev {pk['prompt_rev']} is not the deterministic assembly (§7)")
    return errs


def assemble_prompt(bundle, shot):
    """Deterministic §7 assembly. Returns sections, prompt and negative prompt."""
    proj = bundle["project"]
    style = proj["style"]
    scene = next(s for s in bundle["scenes"] if s["id"] == shot["scene_id"])
    chars = {c["id"]: c for c in bundle["characters"]}
    costumes = {c["id"]: c for c in costumes_of(bundle)}
    props = {p["id"]: p for p in bundle.get("props", [])}
    env = next(e for e in bundle["environments"] if e["id"] == shot["environment_id"])
    cam = shot["camera"]

    subjects = []
    for c in shot["characters"]:
        if c.get("frame_position") == "off_screen":
            continue
        cid = c["character_id"]
        part = chars[cid]["anchor_description"]
        cst = scene["wardrobe"].get(cid)
        if cst:
            part += ", wearing " + costumes[cst]["anchor_description"]
        held = [props[p["prop_id"]]["anchor_description"] for p in shot["props"]
                if p.get("held_by") == cid and props[p["prop_id"]]["hero"]]
        if held:
            part += ", holding " + " and ".join(held)
        subjects.append(part)

    env_parts = [env["anchor_description"], scene["time_of_day"], scene.get("weather", ""), scene.get("continuity_state", "")]
    constraints = style["forbidden"] + ([shot["negative"]] if shot.get("negative") else [])
    sections = {
        "framing": f"{cam['framing']} {cam['angle']} shot, {cam['lens_mm']:g}mm lens, {cam['movement']}",
        "subject": "; ".join(subjects),
        "action": shot["action"],
        "performance": shot.get("performance", ""),
        "environment": ", ".join(p for p in env_parts if p),
        "lighting": cam["lighting"],
        "style": ", ".join(p for p in [
            style["look"],
            "palette " + ", ".join(c["name"] for c in style["palette"]),
            f"{style['grain']} grain" if style.get("grain") else "",
            f"{style['contrast']} contrast" if style.get("contrast") else "",
        ] if p),
        "constraints": ", ".join(constraints),
    }
    order = ["framing", "subject", "action", "performance", "environment", "lighting", "style"]
    prompt = ". ".join(sections[k].rstrip(" .;") for k in order if sections[k]) + "."
    return {"sections": sections, "prompt": prompt, "negative_prompt": sections["constraints"] or None}


# --- template generation -------------------------------------------------

KEEP_KEYS = {
    # identifiers, enums and structural values that must stay valid
    "id", "project_id", "character_id", "voice_id", "environment_id", "scene_id", "shot_id", "prop_id",
    "target_id", "held_by", "owner_character", "match_from", "start_frame", "end_frame", "story_beat",
    "beat_id", "role_in_story", "framing", "angle", "movement_speed", "screen_direction", "frame_position",
    "hand", "transition_in", "transition_out", "generation_kind", "state", "view", "source", "role",
    "status", "kind", "heading", "hex", "aspect_ratio", "resolution", "entity_id", "schema_version",
}

ID_LIKE = re.compile(r"^(#[0-9A-Fa-f]{6}|(PRJ|CHR|CST|PRP|ENV|VOC|REF|SB|RVW)-[A-Z0-9-]+|SC[0-9]{3}[A-Z]?(-SH[0-9]{3}[A-Z]?)?(-T[0-9]{2})?)$")

FILES = {
    "characters.template.json": ["characters", "voices"],
    "scenes.template.json": ["project", "environments", "props", "scenes"],
    "shot_list.template.json": ["shots"],
    "storyboard_manifest.template.json": ["storyboard"],
    "higgsfield_prompts.template.json": ["prompts"],
}


def _blank(value, key=None):
    if isinstance(value, dict):
        return {k: _blank(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [_blank(v, key) for v in value]
    if isinstance(value, str) and key not in KEEP_KEYS and not ID_LIKE.match(value):
        return f"<{key or 'text'}: {value}>"
    return value


def build_templates():
    fixture = load(FIXTURE_PATH)
    base = copy.deepcopy(fixture)
    base["project_id"] = "PRJ-TEMPLATE"
    text = json.dumps(base).replace("PRJ-EXAMPLE-LAMPLIGHT", "PRJ-TEMPLATE")
    base = json.loads(text)
    base["project"]["illustrative"] = True
    blanked = {k: (_blank(v) if isinstance(v, (dict, list)) else v) for k, v in base.items()}
    for pk in blanked["prompts"]:
        shot = next(s for s in blanked["shots"] if s["id"] == pk["shot_id"])
        pk.update(assemble_prompt(blanked, shot))
    for name, keys in FILES.items():
        out = {
            "$comment": "TEMPLATE - replace every <field: example> value. Example text is from the illustrative fixture; nothing here was generated by a provider. Rules: docs/creative-workflow.md",
            "schema_version": "1",
            "project_id": "PRJ-TEMPLATE",
        }
        for k in keys:
            out[k] = blanked[k]
        with open(ROOT / name, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(out, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        print(f"wrote templates/{name}")


def main(argv):
    if len(argv) >= 2 and argv[1] == "build-templates":
        build_templates()
        return 0
    if len(argv) < 3 or argv[1] != "validate":
        print(__doc__)
        return 2
    failed = False
    merged = {}
    for path in argv[2:]:
        bundle = load(path)
        bundle.pop("$comment", None)
        errs = schema_errors(bundle)
        if merged and bundle.get("project_id") != merged.get("project_id"):
            errs.append(f"project_id {bundle.get('project_id')} differs from {merged.get('project_id')}")
        for k, v in bundle.items():
            if k in merged and k not in ("schema_version", "project_id"):
                errs.append(f"key {k} appears in more than one file")
            merged.setdefault(k, v)
        print(f"{path}: schema {'FAIL' if errs else 'PASS'}")
        for e in errs:
            print(f"  - {e}")
        failed |= bool(errs)
    if failed:
        print("cross-file references and continuity: SKIPPED (fix schema errors first)")
        return 1
    errs = safe_reference_errors(merged)
    print(f"cross-file references and continuity ({len(argv) - 2} file(s) merged): {'FAIL' if errs else 'PASS'}")
    for e in errs:
        print(f"  - {e}")
    failed |= bool(errs)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
