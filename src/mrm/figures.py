"""Reproducible figure generation, no plotting library required.

Figures are written as hand-assembled SVG from the deterministic layout, so
regenerating them always produces identical bytes. The registry maps figure
names to builders; ``mrm figure NAME --out DIR`` and scripts/make_figures.py
both go through it.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

from . import builders
from .analysis import ProbabilityTable, probability_profile
from .counting import PathCount, path_counts
from .ensemble import EnsembleRow, ensemble
from .evolve import Evolution, TerminalKind, evolve
from .layout import layered_layout
from .machine import Config, Instruction, instructions_from_wfr, machine_from_wfr

INK = "#171717"
MUTED = "#6b6b6b"
HAIRLINE = "#d9d9d9"
SANS = "'IBM Plex Sans', 'Helvetica Neue', Helvetica, Arial, sans-serif"
MONO = "'IBM Plex Mono', Menlo, Consolas, monospace"
# One color per rule, in order of first use; later rules share the gray.
RULE_COLORS = (
    "#2a78d6",
    "#eb6834",
    "#1baf7a",
    "#c98500",
    "#d55181",
    "#008300",
    "#4a3aa7",
    "#e34948",
)
OTHER_RULES = "#8f8e88"

CHAR = 7.25  # advance of the 12 px monospace face
CHIP_HEIGHT = 26.0
ROW = 74.0
GAP = 26.0
MARGIN = 30.0
AXIS = 34.0


def _svg_document(width: float, height: float, body: list[str], title: str | None = None) -> str:
    label = f' role="img" aria-label={quoteattr(title)}' if title else ""
    head = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width:.0f}" '
        f'height="{height:.0f}" viewBox="0 0 {width:.0f} {height:.0f}" '
        f'font-family="{SANS}"{label}>'
    )
    if title:
        head += f"\n<title>{escape(title)}</title>"
    defs = (
        '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" '
        'markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
        '<path d="M 0 0 L 10 5 L 0 10 z" fill="#8f8e88"/></marker></defs>'
    )
    background = f'<rect width="{width:.0f}" height="{height:.0f}" fill="white"/>'
    return "\n".join([head, defs, background, *body, "</svg>"]) + "\n"


def rule_palette(ev: Evolution) -> dict[str, str]:
    """Rule id to color, in order of first use."""
    colors: dict[str, str] = {}
    for edge in ev.edges:
        if edge.rule_id not in colors:
            slot = len(colors)
            colors[edge.rule_id] = RULE_COLORS[slot] if slot < len(RULE_COLORS) else OTHER_RULES
    return colors


Point = tuple[float, float]


@dataclass(frozen=True)
class _Chip:
    """Where a state sits and how much room its label takes."""

    x: float
    y: float
    width: float

    def side(self, direction: int) -> Point:
        return self.x + direction * self.width / 2, self.y

    @property
    def top(self) -> Point:
        return self.x, self.y - CHIP_HEIGHT / 2

    @property
    def bottom(self) -> Point:
        return self.x, self.y + CHIP_HEIGHT / 2


def _route(a: _Chip, b: _Chip, blocked: bool, lane: int) -> tuple[Point, Point, Point, Point]:
    """Bezier points for one arrow, chosen by where the two chips sit.

    Downward arrows leave the bottom and enter the top. Arrows along a row go
    straight across to a neighbor and duck under anything in between. Arrows
    back up swing out to the right, and loops sit beside their chip. ``lane``
    keeps parallel arrows apart.
    """
    shift = 7.0 * lane
    if a == b:
        x, y = a.side(1)
        return (x, y - 6), (x + 30 + shift, y - 24), (x + 30 + shift, y + 24), (x, y + 6)
    if abs(a.y - b.y) < 1:
        direction = 1 if b.x > a.x else -1
        if not blocked:
            (x1, y1), (x2, y2) = a.side(direction), b.side(-direction)
            third = (x2 - x1) / 3
            return (
                (x1, y1 + shift),
                (x1 + third, y1 + shift),
                (x2 - third, y2 + shift),
                (x2, y2 + shift),
            )
        (x1, y1), (x2, y2) = a.bottom, b.bottom
        dip = 22 + shift
        return (x1, y1), (x1, y1 + dip), (x2, y2 + dip), (x2, y2)
    if b.y > a.y:
        (x1, y1), (x2, y2) = a.bottom, b.top
        bend = (y2 - y1) * 0.5
        return (x1 + shift, y1), (x1 + shift, y1 + bend), (x2 + shift, y2 - bend), (x2 + shift, y2)
    (x1, y1), (x2, y2) = a.side(1), b.side(1)
    out = max(x1, x2) + 34 + 0.12 * abs(y1 - y2) + shift
    return (x1, y1), (out, y1), (out, y2), (x2, y2)


def _arrow(points: tuple[Point, Point, Point, Point], color: str) -> str:
    """One arrow: a curve that stops where its own head begins."""
    p0, p1, p2, (x, y) = points
    angle = math.atan2(y - p2[1], x - p2[0])
    ux, uy = math.cos(angle), math.sin(angle)
    head, half = 8.0, 3.4
    bx, by = x - ux * head, y - uy * head
    return (
        f'<path d="M {p0[0]:.1f} {p0[1]:.1f} C {p1[0]:.1f} {p1[1]:.1f}, '
        f'{p2[0]:.1f} {p2[1]:.1f}, {bx:.1f} {by:.1f}" fill="none" stroke="{color}" '
        'stroke-width="1.5"/>'
        f'<path d="M {x:.1f} {y:.1f} L {bx - uy * half:.1f} {by + ux * half:.1f} '
        f'L {bx + uy * half:.1f} {by - ux * half:.1f} z" fill="{color}"/>'
    )


class _GraphDrawing:
    """An evolution placed on the page: chips, arrows, and step numbers."""

    def __init__(self, ev: Evolution, node_text: Callable[[int], str] | None, upto: int | None):
        self.ev = ev
        layers = ev.layers if upto is None else ev.layers[: upto + 1]
        self.layers = layers
        self.shown = {n for layer in layers for n in layer}
        self.one_pc = len({config.pc for config in ev.nodes.values()}) == 1
        self.node_text = node_text
        widths = {n: self._width(n) for n in self.shown}
        pitch = max(widths.values(), default=40.0) + GAP
        places = layered_layout(ev, x_gap=pitch, y_gap=ROW)
        self.chips = {n: _Chip(places[n][0], places[n][1], widths[n]) for n in self.shown}
        self.colors = rule_palette(ev)
        self.arrows = self._arrows()
        xs = [c.x - c.width / 2 for c in self.chips.values()]
        xs += [c.x + c.width / 2 for c in self.chips.values()]
        xs += [x for _, points, _ in self.arrows for x, _ in _hull(points)]
        ys = [c.y for c in self.chips.values()]
        ys += [y for _, points, _ in self.arrows for _, y in _hull(points)]
        self.left, self.right = min(xs, default=0.0), max(xs, default=0.0)
        self.top = min(ys, default=0.0) - CHIP_HEIGHT / 2
        self.bottom = max(ys, default=0.0) + CHIP_HEIGHT / 2

    def _label(self, node: int) -> tuple[str | None, str]:
        """Badge and text. The pc is only worth a badge when it varies."""
        if self.node_text:
            return None, self.node_text(node)
        config = self.ev.nodes[node]
        registers = ", ".join(str(r) for r in config.registers)
        return None if self.one_pc else str(config.pc), registers

    def _width(self, node: int) -> float:
        badge, text = self._label(node)
        return max(34.0, len(text) * CHAR + 18 + (len(badge) * CHAR + 12 if badge else 0))

    def _arrows(self) -> list[tuple[int, tuple[Point, Point, Point, Point], str]]:
        place = {n: (r, i) for r, layer in enumerate(self._rows()) for i, n in enumerate(layer)}
        layer_of = {n: t for t, layer in enumerate(self.layers) for n in layer}
        lanes: dict[tuple[int, int], int] = {}
        out = []
        for edge in self.ev.edges:
            if edge.src not in self.shown or edge.dst not in self.shown:
                continue
            pair = (edge.src, edge.dst)
            lane = lanes.get(pair, 0)
            lanes[pair] = lane + 1
            (r1, i1), (r2, i2) = place[edge.src], place[edge.dst]
            blocked = r1 == r2 and abs(i1 - i2) > 1
            if r1 == r2 and (edge.dst, edge.src) in lanes:
                lane += 1  # a pair of arrows both ways along a row
            points = _route(self.chips[edge.src], self.chips[edge.dst], blocked, lane)
            layer = max(layer_of[edge.src], layer_of[edge.dst])
            out.append((layer, points, self.colors[edge.rule_id]))
        return out

    def _rows(self) -> list[list[int]]:
        return [sorted(layer, key=lambda n: self.chips[n].x) for layer in self.layers]

    def draw(self, wrap: Callable[[int, str], str] | None = None, axis: bool = True) -> list[str]:
        """Drawing instructions, back to front. ``wrap`` may group a layer's parts."""
        place = wrap or (lambda _layer, part: part)
        body = []
        if axis and len(self.layers) > 1:
            for t, layer in enumerate(self.layers):
                y = self.chips[layer[0]].y
                body.append(
                    f'<text x="{self.left - 18:.1f}" y="{y + 4:.1f}" text-anchor="end" '
                    f'font-family="{MONO}" font-size="11" fill="{MUTED}">{t}</text>'
                )
        body.extend(place(layer, _arrow(points, color)) for layer, points, color in self.arrows)
        for t, layer in enumerate(self.layers):
            body.extend(place(t, self._chip(node)) for node in layer)
        return body

    def _chip(self, node: int) -> str:
        chip = self.chips[node]
        badge, text = self._label(node)
        kind = self.ev.terminals.get(node)
        ends = kind is not None and kind is not TerminalKind.CUTOFF
        fill, stroke, ink = (INK, INK, "white") if ends else ("white", INK, INK)
        dash = ' stroke-dasharray="3 2.5"' if kind is TerminalKind.CUTOFF else ""
        x0, y0 = chip.x - chip.width / 2, chip.y - CHIP_HEIGHT / 2
        parts = [
            f'<rect x="{x0:.1f}" y="{y0:.1f}" width="{chip.width:.1f}" '
            f'height="{CHIP_HEIGHT:.0f}" rx="6" fill="{fill}" stroke="{stroke}" '
            f'stroke-width="1.1"{dash}/>'
        ]
        center = chip.x
        if badge is not None:
            room = len(badge) * CHAR + 12
            parts.append(
                f'<text x="{x0 + room / 2 + 2:.1f}" y="{chip.y + 4:.1f}" text-anchor="middle" '
                f'font-family="{MONO}" font-size="12" fill="{ink}" fill-opacity="0.55">'
                f"{escape(badge)}</text>"
                f'<line x1="{x0 + room + 1:.1f}" y1="{y0 + 6:.1f}" x2="{x0 + room + 1:.1f}" '
                f'y2="{y0 + CHIP_HEIGHT - 6:.1f}" stroke="{ink}" stroke-opacity="0.3"/>'
            )
            center += room / 2
        parts.append(
            f'<text x="{center:.1f}" y="{chip.y + 4:.1f}" text-anchor="middle" '
            f'font-family="{MONO}" font-size="12" fill="{ink}">{escape(text)}</text>'
        )
        return "".join(parts)


def _hull(points: tuple[Point, Point, Point, Point]) -> list[Point]:
    """Points on the curve, for measuring how far an arrow reaches."""
    p0, p1, p2, p3 = points
    out = []
    for i in range(9):
        t = i / 8
        a, b, c, d = (1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t**3
        out.append(
            (
                a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
                a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
            )
        )
    return out


def evolution_svg(
    ev: Evolution,
    *,
    caption: str | None = None,
    node_text: Callable[[int], str] | None = None,
    upto: int | None = None,
) -> str:
    """Render an evolution top to bottom, one row per step.

    Arrows are colored by rule. States where a path ends are solid and states
    a cap cut off are dashed. ``upto`` draws only the first steps.
    """
    drawing = _GraphDrawing(ev, node_text, upto)
    return _framed(drawing, drawing.draw(), caption)


def _framed(drawing: _GraphDrawing, parts: list[str], caption: str | None) -> str:
    head = 34.0 if caption else 0.0
    width = drawing.right - drawing.left + 2 * MARGIN + AXIS
    dx = MARGIN + AXIS - drawing.left
    if caption and width < len(caption) * 7.6 + 2 * MARGIN:
        wider = len(caption) * 7.6 + 2 * MARGIN
        dx += (wider - width) / 2
        width = wider
    height = drawing.bottom - drawing.top + 2 * MARGIN + head
    body = []
    if caption:
        body.append(
            f'<text x="{width / 2:.1f}" y="{MARGIN + 2:.1f}" text-anchor="middle" '
            f'font-size="15" fill="{INK}">{escape(caption)}</text>'
        )
    body.append(f'<g transform="translate({dx:.1f} {MARGIN + head - drawing.top:.1f})">')
    body.extend(parts)
    body.append("</g>")
    return _svg_document(width, height, body, title=caption)


def probability_plot_svg(
    tables: Sequence[ProbabilityTable], *, caption: str | None = None, max_value: int | None = None
) -> str:
    """The WFR ``ProbabilityPlot``: where paths are, step by step.

    One row per step. The dots show the share of paths at each instruction,
    and square ``n`` of a register block shows the share of paths in which
    that register is at least ``n``. Darker means more of them.
    """
    drawing = _RegistersDrawing(tables, max_value)
    head = 34.0 if caption else 0.0
    width = max(drawing.width + 2 * MARGIN, len(caption or "") * 7.6 + 2 * MARGIN)
    body = []
    if caption:
        body.append(
            f'<text x="{width / 2:.1f}" y="{MARGIN + 2:.1f}" text-anchor="middle" '
            f'font-size="15" fill="{INK}">{escape(caption)}</text>'
        )
    body.append(f'<g transform="translate({MARGIN:.1f} {MARGIN + head:.1f})">')
    body.extend(drawing.draw())
    body.append("</g>")
    return _svg_document(width, drawing.height + 2 * MARGIN + head, body, title=caption)


class _RegistersDrawing:
    """The probability plot's blocks, laid out once and drawn at any size."""

    CELL = 12.0
    BETWEEN = 26.0
    HEAD = 36.0

    def __init__(self, tables: Sequence[ProbabilityTable], max_value: int | None = None):
        self.tables = tables
        self.pcs = max((len(table.pc_probs) for table in tables), default=1)
        registers = len(tables[0].register_tails) if tables else 0
        self.tops = []
        for j in range(registers):
            reached = max(sum(1 for p in table.register_tails[j] if p) for table in tables)
            self.tops.append(max(1, min(reached, max_value or reached)))
        self.width = AXIS + self.CELL * (self.pcs + sum(self.tops)) + self.BETWEEN * registers
        self.height = self.HEAD + self.CELL * len(tables)

    def draw(self) -> list[str]:
        cell = self.CELL
        starts = [AXIS]
        for wide in (self.pcs, *self.tops[:-1]) if self.tops else ():
            starts.append(starts[-1] + wide * cell + self.BETWEEN)
        titles = ["instruction", *(f"r{j}" for j in range(1, len(self.tops) + 1))]
        body = [
            f'<text x="{x:.1f}" y="10" font-size="12" fill="{INK}">{title}</text>'
            for x, title in zip(starts, titles, strict=True)
        ]
        for x, wide in zip(starts, (self.pcs, *self.tops), strict=True):
            ticks = {1, wide} | {n for n in range(5, wide - 1, 5)}
            body.extend(
                f'<text x="{x + (n - 0.5) * cell:.1f}" y="27" text-anchor="middle" '
                f'font-family="{MONO}" font-size="9" fill="{MUTED}">{n}</text>'
                for n in sorted(ticks)
            )
        every = 1 if len(self.tables) <= 40 else 5 if len(self.tables) <= 120 else 20
        for row, table in enumerate(self.tables):
            y = self.HEAD + row * cell
            if row % every == 0:
                body.append(
                    f'<text x="{AXIS - 12:.1f}" y="{y + cell - 3:.1f}" text-anchor="end" '
                    f'font-family="{MONO}" font-size="9" fill="{MUTED}">{table.depth}</text>'
                )
            for i, share in enumerate(table.pc_probs):
                if share:
                    body.append(
                        f'<circle cx="{starts[0] + (i + 0.5) * cell:.1f}" '
                        f'cy="{y + cell / 2:.1f}" r="{cell * 0.36:.1f}" fill="{INK}" '
                        f'fill-opacity="{_opacity(share)}"/>'
                    )
            for x, wide, tail in zip(starts[1:], self.tops, table.register_tails, strict=True):
                body.extend(
                    f'<rect x="{x + k * cell + 0.5:.1f}" y="{y + 0.5:.1f}" '
                    f'width="{cell - 1:.0f}" height="{cell - 1:.0f}" fill="{INK}" '
                    f'fill-opacity="{_opacity(share)}"/>'
                    for k, share in enumerate(tail[:wide])
                    if share
                )
        return body


def _opacity(share: Fraction) -> str:
    return f"{max(float(share), 0.04):.2f}".rstrip("0").rstrip(".")


def share_card_svg(
    ev: Evolution,
    tables: Sequence[ProbabilityTable],
    *,
    name: str,
    lead: str,
    tail: str,
    link: str,
    view: str = "graph",
) -> str:
    """A 1200 by 630 picture of one run: the result in words beside its graph.

    This is what a pasted link previews and what the explorer copies as an
    image, so it has to make sense with nothing around it.
    """
    width, height, column, pad = 1200.0, 630.0, 560.0, 56.0
    if view == "registers" and tables:
        plot = _RegistersDrawing(tables[:46])
        parts, left, top = plot.draw(), 0.0, 0.0
        wide, tall = plot.width, plot.height
    else:
        # Enough rows to read; a taller graph runs off the bottom of the card.
        graph = _GraphDrawing(ev, None, 11)
        parts, left, top = graph.draw(), graph.left - AXIS, graph.top
        wide, tall = graph.right - left, graph.bottom - top
    room = width - column - pad
    scale = min(room / wide, (height - 2 * pad) / tall, 1.6)
    x = column + (room - wide * scale) / 2
    y = (height - tall * scale) / 2
    lead_size = 72.0 if len(lead) <= 13 else 54.0 if len(lead) <= 18 else 42.0
    lines = _wrap(tail, 25)
    y_lead = height / 2 - 20 * (len(lines) - 1)
    body = [
        f'<text x="{pad:.0f}" y="{pad + 22:.0f}" font-size="24" fill="{MUTED}">'
        f"{escape(name)}</text>",
        f'<text x="{pad:.0f}" y="{y_lead:.0f}" font-size="{lead_size:.0f}" font-weight="600" '
        f'letter-spacing="-1.4" fill="{INK}">{escape(lead)}</text>',
    ]
    body.extend(
        f'<text x="{pad:.0f}" y="{y_lead + 52 + 42 * i:.0f}" font-size="34" '
        f'fill="#4a4a4a">{escape(line)}</text>'
        for i, line in enumerate(lines)
    )
    body.append(
        f'<text x="{pad:.0f}" y="{height - pad:.0f}" font-family="{MONO}" font-size="17" '
        f'fill="{MUTED}">{escape(link)}</text>'
    )
    body.append(
        f'<g transform="translate({x - left * scale:.1f} {y - top * scale:.1f}) '
        f'scale({scale:.3f})">'
    )
    body.extend(parts)
    body.append("</g>")
    return _svg_document(width, height, body, title=f"{name}: {lead} {tail}")


def _wrap(text: str, limit: int) -> list[str]:
    lines = [""]
    for word in text.split():
        candidate = f"{lines[-1]} {word}".strip()
        if len(candidate) > limit and lines[-1]:
            lines.append(word)
        else:
            lines[-1] = candidate
    return lines


def growth_svg(series: list[tuple[str, list[int]]], caption: str) -> str:
    """A small line chart of growth series (layer sizes per step)."""
    width, height, pad = 560.0, 320.0, 48.0
    top = max((max(s) for _, s in series if s), default=1)
    steps = max((len(s) for _, s in series), default=1)
    colors = ["#2a78d6", "#eb6834", "#1baf7a", "#4a3aa7"]

    def x_at(i: int) -> float:
        return pad + i * (width - 2 * pad) / max(steps - 1, 1)

    def y_at(v: int) -> float:
        return height - pad - v * (height - 2 * pad) / top

    body = [
        f'<text x="{width / 2:.1f}" y="24" text-anchor="middle" font-size="15" '
        f'fill="{INK}">{escape(caption)}</text>',
        f'<line x1="{pad}" y1="{height - pad}" x2="{width - pad}" '
        f'y2="{height - pad}" stroke="#333"/>',
        f'<line x1="{pad}" y1="{pad}" x2="{pad}" y2="{height - pad}" stroke="#333"/>',
        f'<text x="{pad - 8:.1f}" y="{y_at(top) + 4:.1f}" text-anchor="end" '
        f'font-size="11" fill="#333">{top}</text>',
        f'<text x="{pad - 8:.1f}" y="{height - pad + 4:.1f}" text-anchor="end" '
        f'font-size="11" fill="#333">0</text>',
        f'<text x="{width - pad:.1f}" y="{height - pad + 20:.1f}" text-anchor="end" '
        f'font-size="11" fill="#333">step {steps - 1}</text>',
    ]
    for color, (label, values) in zip(colors, series, strict=False):
        points = " ".join(f"{x_at(i):.1f},{y_at(v):.1f}" for i, v in enumerate(values))
        body.append(f'<polyline points="{points}" fill="none" stroke="{color}" stroke-width="2"/>')
        if values:
            body.append(
                f'<text x="{x_at(len(values) - 1) + 6:.1f}" '
                f'y="{y_at(values[-1]) + 4:.1f}" font-size="12" '
                f'fill="{color}">{label}</text>'
            )
    return _svg_document(width, height, body)


def _figure_fibonacci_dag() -> dict[str, str]:
    machine = builders.fibonacci_machine()
    ev = evolve(machine, Config(1, (12,)))
    counts = path_counts(ev)

    def text(node: int) -> str:
        count = counts[node]
        suffix = "?" if isinstance(count, PathCount) else str(count)
        return f"{ev.nodes[node].registers[0]}:{suffix}"

    caption = "Fibonacci recursion from 12: each k, and the paths that reach it"
    return {"fibonacci-dag.svg": evolution_svg(ev, caption=caption, node_text=text)}


def _figure_grid_paths() -> dict[str, str]:
    ev = evolve(builders.grid_paths_machine(3, 3), Config(1, (0, 0)))
    caption = "Grid paths, 3 by 3: 20 paths through 16 states"

    def text(node: int) -> str:
        i, j = ev.nodes[node].registers
        return f"{i},{j}"

    return {"grid-paths.svg": evolution_svg(ev, caption=caption, node_text=text)}


def _figure_collatz_multiway() -> dict[str, str]:
    machine = machine_from_wfr(builders.collatz_instructions(), 2)
    ev = evolve(machine, Config(8, (0, 5)), max_steps=30)
    caption = "Collatz from 5, trying 3n + 1 and n / 2 every time"

    return {"collatz-multiway.svg": evolution_svg(ev, caption=caption)}


def _figure_growth() -> dict[str, str]:
    machine = builders.fibonacci_machine()
    tree = evolve(machine, Config(1, (16,)), mode="tree", max_states=10**6)
    states = evolve(machine, Config(1, (16,)), mode="states")
    caption = "Fibonacci k = 16: tree frontier vs merged states per step"
    return {
        "growth.svg": growth_svg(
            [("tree", tree.growth_series()), ("states", states.growth_series())],
            caption,
        )
    }


FIGURES: dict[str, Callable[[], dict[str, str]]] = {
    "fibonacci-dag": _figure_fibonacci_dag,
    "grid-paths": _figure_grid_paths,
    "collatz-multiway": _figure_collatz_multiway,
    "growth": _figure_growth,
}


def make_figure(name: str, out_dir: Path) -> list[Path]:
    """Write one figure (or all with ``name == "all"``); returns the paths."""
    names = list(FIGURES) if name == "all" else [name]
    written = []
    for figure_name in names:
        if figure_name not in FIGURES:
            raise KeyError(f"unknown figure {figure_name!r}; known: {list(FIGURES)}")
        out_dir.mkdir(parents=True, exist_ok=True)
        for filename, content in FIGURES[figure_name]().items():
            path = out_dir / filename
            path.write_text(content)
            written.append(path)
    return written


SUCCESS_COLOR = "#2a78d6"
FAIL_COLOR = "#eb6834"


def _gray(reg: int, n_registers: int) -> str:
    """The WFR grayscale for register identity: r1 light, higher darker."""
    level = 0.8 if n_registers <= 1 else 0.8 + (reg - 1) * (0.5 - 0.8) / (n_registers - 1)
    value = round(level * 255)
    return f"rgb({value},{value},{value})"


def _instruction_triangle(cx: float, cy: float, size: float, op: str) -> str:
    """Direction marker: increments point right, decrements point left."""
    tip = cx + size if op == "inc" else cx - size
    back = cx - size * 0.6 if op == "inc" else cx + size * 0.6
    return (
        f'<polygon points="{tip:.1f},{cy:.1f} {back:.1f},{cy - size * 0.8:.1f} '
        f'{back:.1f},{cy + size * 0.8:.1f}" fill="#222"/>'
    )


def rule_plot_svg(instructions: Sequence[Instruction], n_registers: int) -> str:
    """The WFR ``RulePlot``, drawn to this project's palette.

    Instruction boxes sit in a row, shaded by the register they touch, with
    a direction marker for increment or decrement. Success branches arch
    above the row and fail branches below; arch height grows with jump
    distance, as in the original. Success is blue and failure orange here
    (the original used green and red).
    """
    scale = 56.0
    m = len(instructions)
    arcs: list[tuple[int, int, bool]] = []
    for i, ins in enumerate(instructions, start=1):
        arcs.extend((i, t, False) for t in ins.next_pcs)
        arcs.extend((i, t, True) for t in ins.fail_pcs)
    heights = [1.0]
    depths = [0.4]
    for i, t, is_fail in arcs:
        magnitude = max(1.0, abs(i - t) ** 0.5) + (0.0 if is_fail else 1.0)
        (depths if is_fail else heights).append(magnitude)
    top = max(heights) + 0.7
    bottom = max(depths) + 0.9
    width = (
        (max(t for i, t, _ in arcs for t in (i, t)) + 1.4) * scale if arcs else (m + 1.4) * scale
    )
    height = (top + bottom + 1.0) * scale

    def x_at(unit: float) -> float:
        return unit * scale

    def y_at(unit: float) -> float:  # world y up, box spans 0..1
        return (top + 1.0 - unit) * scale

    body = []
    for i, t, is_fail in arcs:
        x1, x2 = x_at(i + 0.5), x_at(t + 0.5)
        magnitude = max(1.0, abs(i - t) ** 0.5) + (0.0 if is_fail else 1.0)
        y0 = y_at(0.0 if is_fail else 1.0)
        peak = y_at(-magnitude - 0.35 if is_fail else 1.0 + magnitude)
        color = FAIL_COLOR if is_fail else SUCCESS_COLOR
        spread = 0.0 if i != t else 0.35 * scale
        body.append(
            f'<path d="M {x1 - spread:.1f} {y0:.1f} C {x1 - spread:.1f} {peak:.1f}, '
            f'{x2 + spread:.1f} {peak:.1f}, {x2 + spread:.1f} {y0:.1f}" fill="none" '
            f'stroke="{color}" stroke-width="1.6" marker-end="url(#arrow)"/>'
        )
    for i, ins in enumerate(instructions, start=1):
        left, size = x_at(i + 0.1), 0.8 * scale
        box_top = y_at(0.9)
        body.append(
            f'<rect x="{left:.1f}" y="{box_top:.1f}" width="{size:.1f}" '
            f'height="{size:.1f}" rx="4" fill="{_gray(ins.reg, n_registers)}" '
            'stroke="#333" stroke-width="1"/>'
        )
        body.append(_instruction_triangle(x_at(i + 0.5), y_at(0.5), 0.16 * scale, ins.op))
        body.append(
            f'<text x="{x_at(i + 0.5):.1f}" y="{y_at(-0.28):.1f}" text-anchor="middle" '
            f'font-size="12" fill="#555">{i}</text>'
        )
    return _svg_document(
        width,
        height,
        body,
        title=f"Rule diagram of {m} instructions: blue arcs are success branches, "
        "orange arcs are fail branches",
    )


def circle_plot_svg(instructions: Sequence[Instruction], n_registers: int) -> str:
    """The WFR ``CirclePlot``: instructions on a circle, arrows between them.

    Success arrows in blue, fail arrows in orange (green and red in the
    original); jump targets past the program end are drawn as smaller open
    halt nodes on the same circle.
    """
    scale = 54.0
    m = len(instructions)
    targets = {t for ins in instructions for t in (*ins.next_pcs, *ins.fail_pcs)}
    total = max(m, max(targets, default=m))
    radius = 3.0
    node_r = 0.30

    def position(pc: int) -> tuple[float, float]:
        angle = 2 * math.pi * (pc - 1) / total
        return radius * math.cos(angle), radius * math.sin(angle)

    def to_px(x: float, y: float) -> tuple[float, float]:
        margin = radius + 1.1
        return (x + margin) * scale, (margin - y) * scale

    side = (2 * (radius + 1.1)) * scale
    body = []
    for i, ins in enumerate(instructions, start=1):
        for is_fail, pcs in ((False, ins.next_pcs), (True, ins.fail_pcs)):
            color = FAIL_COLOR if is_fail else SUCCESS_COLOR
            for t in pcs:
                if t == i:
                    cx, cy = to_px(*position(i))
                    away = math.atan2(cy - side / 2, cx - side / 2)
                    lx = cx + math.cos(away) * node_r * scale * 2.1
                    ly = cy + math.sin(away) * node_r * scale * 2.1
                    body.append(
                        f'<circle cx="{lx:.1f}" cy="{ly:.1f}" r="{node_r * scale * 0.75:.1f}" '
                        f'fill="none" stroke="{color}" stroke-width="1.6"/>'
                    )
                    continue
                x1, y1 = position(i)
                x2, y2 = position(t)
                length = math.hypot(x2 - x1, y2 - y1) or 1.0
                inset = node_r + 0.12
                ux, uy = (x2 - x1) / length, (y2 - y1) / length
                a = to_px(x1 + ux * inset, y1 + uy * inset)
                b = to_px(x2 - ux * inset, y2 - uy * inset)
                body.append(
                    f'<line x1="{a[0]:.1f}" y1="{a[1]:.1f}" x2="{b[0]:.1f}" y2="{b[1]:.1f}" '
                    f'stroke="{color}" stroke-width="1.6" marker-end="url(#arrow)"/>'
                )
    for pc in range(1, total + 1):
        cx, cy = to_px(*position(pc))
        if pc <= m:
            ins = instructions[pc - 1]
            body.append(
                f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{node_r * scale:.1f}" '
                f'fill="{_gray(ins.reg, n_registers)}" stroke="#333" stroke-width="1.1"/>'
            )
            body.append(_instruction_triangle(cx, cy, 0.13 * scale, ins.op))
        else:
            body.append(
                f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{node_r * scale * 0.62:.1f}" '
                'fill="white" stroke="#999" stroke-width="1.1" stroke-dasharray="3 2"/>'
            )
        body.append(
            f'<text x="{cx:.1f}" y="{cy + node_r * scale + 14:.1f}" text-anchor="middle" '
            f'font-size="12" fill="#555">{pc}</text>'
        )
    return _svg_document(
        side,
        side,
        body,
        title=f"Circle diagram of {m} instructions with success arrows in blue "
        "and fail arrows in orange",
    )


def scatter_svg(rows: Sequence[EnsembleRow], caption: str) -> str:
    """Complexity against realized branching, one point per machine.

    Machines whose evolution dies immediately sit on the floor as open gray
    circles; the dashed diagonal marks perfect prediction.
    """
    width, height, pad = 560.0, 420.0, 56.0
    xs = [row.complexity for row in rows] or [1.0]
    ys = [row.mean_branching for row in rows] or [1.0]
    low = min(*xs, *ys, 0.9)
    high = max(*xs, *ys, 1.1) + 0.1

    def px(value: float) -> float:
        return pad + (value - low) * (width - 2 * pad) / (high - low)

    def py(value: float) -> float:
        return height - pad - (value - low) * (height - 2 * pad) / (high - low)

    body = [
        f'<text x="{width / 2:.1f}" y="24" text-anchor="middle" font-size="15" '
        f'fill="{INK}">{escape(caption)}</text>',
        f'<line x1="{pad}" y1="{height - pad}" x2="{width - pad}" '
        f'y2="{height - pad}" stroke="#333"/>',
        f'<line x1="{pad}" y1="{pad}" x2="{pad}" y2="{height - pad}" stroke="#333"/>',
        f'<line x1="{px(low):.1f}" y1="{py(low):.1f}" x2="{px(high):.1f}" y2="{py(high):.1f}" '
        'stroke="#999" stroke-width="1" stroke-dasharray="5 4"/>',
        f'<text x="{width / 2:.1f}" y="{height - 14:.1f}" text-anchor="middle" '
        'font-size="12" fill="#555">complexity (predicted branching)</text>',
        f'<text x="18" y="{height / 2:.1f}" text-anchor="middle" font-size="12" fill="#555" '
        f'transform="rotate(-90 18 {height / 2:.1f})">realized branching of the path tree</text>',
    ]
    for value in (1.0, 1.5, 2.0, 2.5, 3.0):
        if low <= value <= high:
            body.append(
                f'<text x="{px(value):.1f}" y="{height - pad + 16:.1f}" text-anchor="middle" '
                f'font-size="11" fill="#777">{value:g}</text>'
            )
            body.append(
                f'<text x="{pad - 8:.1f}" y="{py(value) + 4:.1f}" text-anchor="end" '
                f'font-size="11" fill="#777">{value:g}</text>'
            )
    for row in rows:
        if row.mean_branching == 0.0:
            body.append(
                f'<circle cx="{px(row.complexity):.1f}" cy="{py(low):.1f}" r="3.5" '
                'fill="none" stroke="#999" stroke-width="1.2">'
                f"<title>seed {row.seed}: died at step 0</title></circle>"
            )
        else:
            body.append(
                f'<circle cx="{px(row.complexity):.1f}" cy="{py(row.mean_branching):.1f}" '
                f'r="4" fill="{SUCCESS_COLOR}" stroke="white" stroke-width="1.5">'
                f"<title>seed {row.seed}: complexity {row.complexity:.3f}, "
                f"branching {row.mean_branching:.3f}, {row.states} states</title></circle>"
            )
    return _svg_document(width, height, body)


def animated_reveal_svg(ev: Evolution, caption: str, node_text: Callable[[int], str]) -> str:
    """The step-by-step reveal as a self-contained CSS-animated SVG.

    Each layer fades in at its own moment and the whole cycle loops, which is
    the animation a printed figure cannot do. Plays anywhere the SVG renders
    as an image, including a GitHub README. Without animation support, or
    with reduced motion asked for, it is simply the finished graph.
    """
    drawing = _GraphDrawing(ev, node_text, None)
    count = len(ev.layers)
    duration = 0.7 * count + 4.0

    rules = []
    for index in range(count):
        start = 1.0 + index * 62.0 / max(count - 1, 1)
        rules.append(
            f"@keyframes reveal{index} {{ 0%, {start:.1f}% {{ opacity: 0 }} "
            f"{start + 3.0:.1f}%, 96% {{ opacity: 1 }} 100% {{ opacity: 0 }} }}\n"
            f".layer{index} {{ animation: reveal{index} {duration:.1f}s linear infinite; }}"
        )
    still = "@media (prefers-reduced-motion: reduce) { g { animation: none !important; } }"
    parts = drawing.draw(lambda layer, part: f'<g class="layer{layer}">{part}</g>')
    text = _framed(drawing, parts, caption)
    head, rest = text.split("\n", 1)
    return "\n".join([head, "<style>" + "\n".join([*rules, still]) + "</style>", rest])


def _figure_rule_diagrams() -> dict[str, str]:
    instructions = instructions_from_wfr(builders.collatz_instructions())
    return {
        "collatz-rule-plot.svg": rule_plot_svg(instructions, 2),
        "collatz-circle-plot.svg": circle_plot_svg(instructions, 2),
    }


def _figure_ensemble() -> dict[str, str]:
    rows = ensemble(150, seed=1)
    caption = "150 random machines: the complexity measure against realized branching"
    return {"ensemble.svg": scatter_svg(rows, caption)}


def _figure_fibonacci_reveal() -> dict[str, str]:
    machine = builders.fibonacci_machine()
    ev = evolve(machine, Config(1, (12,)))
    counts = path_counts(ev)

    def text(node: int) -> str:
        count = counts[node]
        suffix = "?" if isinstance(count, PathCount) else str(count)
        return f"{ev.nodes[node].registers[0]}:{suffix}"

    caption = "Fibonacci recursion from 12: each k, and the paths that reach it"
    return {"fibonacci-reveal.svg": animated_reveal_svg(ev, caption, text)}


def _figure_probability_plot() -> dict[str, str]:
    # MRMProbPlot[simpleMRM, {1, {0, 0}}, 25] from the article.
    machine = machine_from_wfr(builders.SIMPLE_MRM, 2)
    tables = probability_profile(machine, Config(1, (0, 0)), 25)
    caption = "Simple machine: where its paths are, step by step"
    return {"probability-plot.svg": probability_plot_svg(tables, caption=caption)}


FIGURES["probability-plot"] = _figure_probability_plot
FIGURES["rule-diagrams"] = _figure_rule_diagrams
FIGURES["ensemble"] = _figure_ensemble
FIGURES["fibonacci-reveal"] = _figure_fibonacci_reveal
