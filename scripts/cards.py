"""Link-preview pictures, drawn by the package and turned into PNG by resvg.

``render_cards`` makes one 1200 by 630 card per catalog machine; the site
build calls it. Run as a script it refreshes the two committed images: the
fallback card and the touch icon.

    pip install resvg-py
    python scripts/cards.py
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
sys.path.insert(0, str(ROOT / "src"))

from mrm.figures import share_card_svg  # noqa: E402
from mrm.presets import CATALOG, load_preset  # noqa: E402
from mrm.serialize import run_document  # noqa: E402
from mrm.web import Session, payload_for  # noqa: E402


def card_svg(machine: str, link: str) -> str:
    entry = next(entry for entry in CATALOG if entry.id == machine)
    doc = load_preset(machine)
    ev = run_document(doc, max_steps=entry.max_steps)
    result = payload_for(ev)["headline"]
    return share_card_svg(
        ev,
        Session.tables(ev, 45),
        name=doc.name or machine,
        lead=result["lead"],
        tail=result["tail"],
        link=link,
        view=entry.view,
    )


def to_png(svg: str, width: int) -> bytes:
    import resvg_py

    # The bundled fonts are cut-down copies under their own names.
    for original, bundled in (("IBM Plex Sans", "MRM Sans"), ("IBM Plex Mono", "MRM Mono")):
        svg = svg.replace(original, bundled)
    fonts = [str(path) for path in sorted((WEB / "card-fonts").glob("*.ttf"))]
    return bytes(
        resvg_py.svg_to_bytes(
            svg_string=svg,
            width=width,
            skip_system_fonts=True,
            font_files=fonts,
            sans_serif_family="MRM Sans",
            monospace_family="MRM Mono",
        )
    )


def render_cards(out: Path, site: str) -> list[str]:
    """Write ``<machine>.png`` for every machine; returns the ones written."""
    out.mkdir(parents=True, exist_ok=True)
    link = site.split("://", 1)[1]
    for entry in CATALOG:
        png = to_png(card_svg(entry.id, f"{link}{entry.id}"), 1200)
        (out / f"{entry.id}.png").write_bytes(png)
    return [entry.id for entry in CATALOG]


def main() -> None:
    from mrm.weblink import SITE

    static = WEB / "static"
    card = to_png(card_svg("fibonacci", SITE.split("://", 1)[1].rstrip("/")), 1200)
    (static / "social-card.png").write_bytes(card)
    icon = (static / "favicon.svg").read_text()
    icon = icon.replace('viewBox="0 0 32 32"', 'viewBox="-3 -3 38 38" width="180" height="180"')
    icon = icon.replace(
        "</style>", "</style><rect x='-3' y='-3' width='38' height='38' fill='#fff'/>"
    )
    (static / "apple-touch-icon.png").write_bytes(to_png(icon, 180))
    for name in ("social-card.png", "apple-touch-icon.png"):
        print(f"wrote {static / name} ({(static / name).stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
