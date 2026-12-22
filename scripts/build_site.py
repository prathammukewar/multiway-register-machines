"""Assemble the static explorer site into web/dist.

Expects the TypeScript to be compiled already (``npm run build`` in web/)
and a wheel to exist in dist/. Writes the front page, one page per catalog
machine (so a shared link has a preview of its own), each machine's stored
first run, the wheel, and the catalog the page reads at startup.
Usage: python scripts/build_site.py [OUT_DIR]
"""

import hashlib
import json
import re
import shutil
import sys
from html import escape
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
PRESETS = ROOT / "src" / "mrm" / "presets"
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

from exercises import exercises_page  # noqa: E402

from mrm.presets import CATALOG, GROUPS, load_preset  # noqa: E402
from mrm.serialize import machine_to_json  # noqa: E402
from mrm.web import DEFAULT_PARAMS, run  # noqa: E402
from mrm.weblink import SITE  # noqa: E402

FRONT = "fibonacci"
FRONT_TITLE = "Multiway register machines: programs that take every branch at once"
FRONT_DESCRIPTION = (
    "Watch a register machine follow every choice at the same time. The graph of everything it"
    " can reach, with exact path counts and stopping odds, worked out in your browser."
)


def stored_run(machine: str, *, k: int | None = None, mode: str = "states") -> dict:
    """The payload the page would get from the engine for this machine."""
    entry = next(entry for entry in CATALOG if entry.id == machine)
    doc = machine_to_json(load_preset(machine))
    if k is not None:
        doc["initial"][1][0] = k
    params = {**DEFAULT_PARAMS, "mode": mode, "max_steps": entry.max_steps}
    payload, _ = run(json.dumps(doc), json.dumps(params))
    if not payload["ok"] or "analysis_error" in payload:
        raise SystemExit(f"error: {machine} does not run: {payload}")
    return payload


def machine_list(root: str, current: str) -> str:
    """The sidebar, as real links so it works before and without JavaScript."""
    lines = []
    for group, title in GROUPS.items():
        lines.append(f"    <h2>{escape(title)}</h2>\n    <ul>")
        for entry in CATALOG:
            if entry.group != group:
                continue
            name = escape(load_preset(entry.id).name or entry.id)
            hook = f"<small>{escape(entry.hook)}</small>" if entry.hook else ""
            here = ' aria-current="page"' if entry.id == current else ""
            lines.append(
                f'      <li><a href="{root}{entry.id}/" data-machine="{entry.id}"{here}>'
                f"{name}{hook}</a></li>"
            )
        lines.append("    </ul>")
    return "\n".join(lines)


def page(template: str, machine: str, payload: dict, *, front: bool, card: str) -> str:
    entry = next(entry for entry in CATALOG if entry.id == machine)
    doc = load_preset(machine)
    result = payload["headline"]
    root = "./" if front else "../"
    sentence = f"{result['lead']} {result['tail']}"
    fields = {
        "ROOT": root,
        "SITE": SITE,
        "URL": SITE if front else f"{SITE}{machine}/",
        "TITLE": FRONT_TITLE if front else f"{doc.name}: {sentence}",
        "DESCRIPTION": FRONT_DESCRIPTION if front else doc.description,
        "CARD": card,
        "CARD_ALT": f"{doc.name}, {sentence}, beside a drawing of the run",
        "NAME": doc.name,
        "LEAD": result["lead"],
        "TAIL": result["tail"],
        "NOTE": result["note"],
        "ABOUT": doc.description,
        "TRY": entry.try_next,
        "RULES": "",
    }
    html = template.replace("{{MACHINES}}", machine_list(root, machine))
    html = re.sub(r"\{\{(\w+)\}\}", lambda m: escape(str(fields[m.group(1)] or "")), html)
    return html


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else WEB / "dist"
    if not (WEB / "js" / "main.js").exists():
        raise SystemExit("error: compile the TypeScript first (npm run build in web/)")
    wheels = list((ROOT / "dist").glob("*-py3-none-any.whl"))
    if not wheels:
        raise SystemExit("error: no wheel in dist/; run python -m build first")
    wheel = max(wheels, key=lambda path: path.stat().st_mtime)

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    # Cache busting without a bundler: every build's modules live in a
    # content-hashed directory, so a new page version can never mix with
    # stale cached modules; relative imports keep working inside it.
    digest = hashlib.sha256()
    for path in [*sorted((WEB / "js").glob("*.js")), WEB / "static" / "styles.css"]:
        digest.update(path.name.encode())
        digest.update(path.read_bytes())
    stamp = digest.hexdigest()[:10]
    shutil.copytree(WEB / "static", out / "static")
    shutil.copytree(WEB / "js", out / f"js-{stamp}")

    try:
        from cards import render_cards

        drawn = set(render_cards(out / "cards", SITE))
    except ImportError:
        print("note: resvg-py is not installed, so every page shares one preview card")
        drawn = set()

    public = out / "public"
    for folder in ("presets", "runs", "wheels"):
        (public / folder).mkdir(parents=True)
    template = (WEB / "index.html").read_text()
    template = template.replace("js/main.js", f"js-{stamp}/main.js")
    template = template.replace("static/styles.css", f"static/styles.css?v={stamp}")

    machines = []
    for entry in CATALOG:
        doc = load_preset(entry.id)
        shutil.copy2(PRESETS / f"{entry.id}.json", public / "presets")
        payload = stored_run(entry.id)
        write_json(public / "runs" / f"{entry.id}.json", payload)
        card = f"{SITE}{f'cards/{entry.id}.png' if entry.id in drawn else 'static/social-card.png'}"
        (out / entry.id).mkdir()
        (out / entry.id / "index.html").write_text(
            page(template, entry.id, payload, front=False, card=card)
        )
        if entry.id == FRONT:
            (out / "index.html").write_text(page(template, FRONT, payload, front=True, card=card))
        knob = entry.knob
        machines.append(
            {
                "id": entry.id,
                "group": entry.group,
                "name": doc.name,
                "description": doc.description,
                "try_next": entry.try_next,
                "max_steps": entry.max_steps,
                "view": entry.view,
                "knob": knob
                and {
                    "label": knob.label,
                    "low": knob.low,
                    "high": knob.high,
                    "register": knob.register,
                },
            }
        )
    # "How it works" folds this tree into this graph.
    write_json(public / "runs" / "story-6-tree.json", stored_run(FRONT, k=6, mode="tree"))
    write_json(public / "runs" / "story-6-merged.json", stored_run(FRONT, k=6))

    groups = [{"id": group, "title": title} for group, title in GROUPS.items()]
    shutil.copy2(wheel, public / "wheels" / wheel.name)
    write_json(
        public / "catalog.json", {"wheel": wheel.name, "groups": groups, "machines": machines}
    )
    exercises = (WEB / "exercises.html").read_text().replace("{{SITE}}", SITE)
    exercises = exercises.replace("static/styles.css", f"static/styles.css?v={stamp}")
    (out / "exercises").mkdir()
    (out / "exercises" / "index.html").write_text(exercises_page(exercises, "../"))
    urls = [SITE, *(f"{SITE}{entry.id}/" for entry in CATALOG), f"{SITE}exercises/"]
    (out / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "".join(f"  <url><loc>{url}</loc></url>\n" for url in urls)
        + "</urlset>\n"
    )
    (out / "404.html").write_text(
        f'<!doctype html><html lang="en"><meta charset="utf-8"><title>Page not found</title>'
        f'<meta name="viewport" content="width=device-width"><link rel="stylesheet" '
        f'href="{SITE}static/styles.css"><body><main class="stage"><h1><span class="sentence">'
        f'There is no machine here</span></h1><p id="note"><a href="{SITE}">Go to the list of'
        f" machines</a></p></main></body></html>\n"
    )
    print(f"assembled {out} ({len(machines)} machines, {len(drawn)} cards, {wheel.name})")


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
