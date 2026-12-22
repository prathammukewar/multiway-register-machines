"""JSON glue between the engine and the explorer page.

The browser worker holds one `Session` and the site build uses the same `run`, so the run that the
build stores for a preset is the same payload the page gets from the engine
once it has loaded. That lets the page draw a preset the moment it opens and
swap the live engine in underneath without the picture changing.

Counts travel as text. A path count can pass 2**53 within a few dozen steps,
and JavaScript numbers would quietly round it.
"""

from __future__ import annotations

import json
import random
from collections.abc import Callable
from typing import Any

from .analysis import (
    ProbabilityTable,
    absorption_time_distribution,
    path_frontiers,
    probability_profile,
    table_from_counts,
)
from .builders import random_program
from .counting import (
    PathCount,
    continuations,
    path_at,
    path_counts,
    strongly_connected_components,
    successor_lists,
)
from .evolve import Evolution, evolve
from .export import to_wl
from .figures import (
    circle_plot_svg,
    evolution_svg,
    probability_plot_svg,
    rule_plot_svg,
    share_card_svg,
)
from .graph import branchial_graph
from .layout import layered_layout
from .machine import Config, complexity, machine_from_wfr
from .serialize import (
    MachineDocument,
    dumps,
    evolution_to_json,
    machine_from_json,
    machine_to_json,
)
from .summary import (
    count_text,
    growth_per_step,
    headline,
    odds_rows,
    outlook,
    routes_by_step,
)

# The settings the page starts with. `mrm.weblink.app_state` uses the same
# values, web/src/main.ts mirrors them, and the catalog overrides the depth.
DEFAULT_PARAMS: dict[str, Any] = {
    "mode": "states",
    "max_steps": 60,
    "max_states": 20_000,
    "max_frontier": 10_000,
    "analyze": True,
}

MAX_ANALYSIS_NODES = 20_000
MAX_ANALYSIS_COMPONENT = 3000
MAX_DIAGRAM_INSTRUCTIONS = 40
MAX_PROFILE_ROWS = 300
MAX_PROFILE_VALUE = 24
MAX_PROFILE_WORK = 150_000
SAMPLE_PATHS = 24
MAX_SAMPLE_EDGES = 6000


def analysis_tractable(ev: Evolution) -> bool:
    """Whether the exact absorption analysis is cheap enough to run inline."""
    if len(ev.nodes) > MAX_ANALYSIS_NODES:
        return False
    succ = successor_lists(ev)
    components = strongly_connected_components(list(ev.nodes), succ)
    return all(len(component) <= MAX_ANALYSIS_COMPONENT for component in components)


def run(doc_text: str, params_text: str) -> tuple[dict[str, Any], Evolution | None]:
    """Evolve a machine document and build the payload the page renders.

    Returns the payload and the evolution (``None`` when the document or the
    settings were rejected, in which case the payload lists the problems).
    """
    params = json.loads(params_text)
    try:
        doc = machine_from_json(json.loads(doc_text))
    except (ValueError, KeyError, TypeError) as exc:
        return {"ok": False, "problems": [f"machine document: {exc}"]}, None
    problems = doc.machine.validate()
    if problems:
        return {"ok": False, "problems": problems}, None
    if doc.initial is None:
        return {"ok": False, "problems": ["no initial configuration set"]}, None
    try:
        ev = evolve(
            doc.machine,
            doc.initial,
            mode=params["mode"],
            max_steps=int(params["max_steps"]),
            max_states=int(params["max_states"]),
            max_frontier=int(params["max_frontier"]),
        )
    except ValueError as exc:
        return {"ok": False, "problems": [str(exc)]}, None
    return payload_for(ev, analyze=bool(params.get("analyze"))), ev


def payload_for(ev: Evolution, *, analyze: bool = True) -> dict[str, Any]:
    """Everything the page shows about one evolution."""
    document = evolution_to_json(ev)
    counts = path_counts(ev)
    document["path_counts"] = {str(n): _count(counts[n]) for n in ev.terminals}
    payload: dict[str, Any] = {
        "ok": True,
        "evolution": document,
        "layout": {str(node): [x, y] for node, (x, y) in layered_layout(ev).items()},
        "paths": {str(node): _count(count) for node, count in counts.items()},
        "samples": _sample_paths(ev),
    }
    totals, payload["profile"] = _profile(ev)
    payload["routes"] = [count_text(total, "path") for total in routes_by_step(ev, totals)]
    if ev.truncation_reason == "max_steps" and max(totals) > 1:
        growth = growth_per_step(totals)
        payload["growth"] = f"{growth:.4f}" if growth else None
        payload["path_sequence"] = [str(total) for total in totals[:16]]

    odds = None
    if analyze and analysis_tractable(ev):
        try:
            odds = outlook(ev)
            payload["odds"] = [
                {"label": label, "share": share, "exact": exact if len(exact) <= 48 else None}
                for label, share, exact in odds_rows(odds)
            ]
            expected = odds.expected_steps
            if expected is not None:
                payload["expected_steps"] = {
                    "value": f"{float(expected):,.2f}".rstrip("0").rstrip("."),
                    "exact": str(expected) if len(str(expected)) <= 48 else None,
                }
            # Without a loop every path ends within as many steps as there are
            # states, so nothing needs cutting off.
            horizon = 300 if continuations(ev) is None else len(ev.nodes)
            if odds.within is not None:
                horizon = odds.within
            times = absorption_time_distribution(ev, horizon, exact=False)
            payload["stopping_times"] = [round(float(p), 6) for p in times.probabilities]
        except Exception as exc:  # the analysis is optional and must never sink a run
            payload["analysis_error"] = str(exc)
    result = headline(ev, totals, odds)
    payload["headline"] = {"lead": result.lead, "tail": result.tail, "note": result.note}

    instructions = ev.machine.instructions
    if instructions is not None:
        payload["complexity"] = f"{complexity(instructions):.4f}"
        if len(instructions) <= MAX_DIAGRAM_INSTRUCTIONS:
            payload["rule_plot"] = rule_plot_svg(instructions, ev.machine.n_registers)
            payload["circle_plot"] = circle_plot_svg(instructions, ev.machine.n_registers)
    return payload


def _count(count: int | PathCount) -> str:
    return "endless" if isinstance(count, PathCount) else count_text(count)


def _profile(ev: Evolution) -> tuple[list[int], dict[str, Any]]:
    """Path totals and the probability plot's rows, for every step on screen."""
    steps = max(len(ev.layers) - 1, 0)
    totals: list[int] = []
    tables: list[ProbabilityTable] = []
    work = 0
    for t, counts in enumerate(path_frontiers(ev.machine, [ev.nodes[n] for n in ev.layers[0]])):
        work += len(counts)
        if t > steps or (t and work > MAX_PROFILE_WORK):
            break
        totals.append(sum(counts.values()))
        if t <= MAX_PROFILE_ROWS:
            tables.append(table_from_counts(t, counts, ev.machine.n_registers, MAX_PROFILE_VALUE))
    rows = [
        [_shares(table.pc_probs), [_shares(tail) for tail in table.register_tails]]
        for table in tables
    ]
    clipped = any(tail[-1] > 0 for table in tables for tail in table.register_tails)
    return totals, {"rows": rows, "clipped_at": MAX_PROFILE_VALUE if clipped else None}


def _shares(values: Any) -> list[float]:
    """Shares to three places, trailing zeros dropped, faint ones kept visible."""
    out = [max(round(float(v), 3), 0.001) if v else 0 for v in values]
    while out and out[-1] == 0:
        out.pop()
    return [int(v) if v == int(v) else v for v in out]


def _sample_paths(ev: Evolution) -> dict[str, Any]:
    """A handful of paths to trace, each a list of positions in the edge list.

    When every path ends they are picked from the full numbered list, spread
    out so that neighbors look different. Otherwise they are seeded random
    runs, cut off at the last step on screen.
    """
    if not ev.edges:
        return {"of": None, "paths": []}
    ways = None if ev.truncated else continuations(ev)
    paths: list[dict[str, Any]] = []
    budget = MAX_SAMPLE_EDGES
    if ways is not None:
        total = sum(ways[root] for root in ev.layers[0])
        spread = ((i * 0x9E3779B1 + 0x2B7E1516) % 2**32 for i in range(1, SAMPLE_PATHS + 1))
        chosen = list(dict.fromkeys(part * total >> 32 for part in spread))
        for index in chosen:
            edges = path_at(ev, index)
            budget -= len(edges)
            if budget < 0:
                break
            paths.append({"number": count_text(index + 1), "edges": edges})
        return {"of": count_text(total), "paths": paths}
    outgoing: dict[int, list[int]] = {n: [] for n in ev.nodes}
    for position, edge in enumerate(ev.edges):
        outgoing[edge.src].append(position)
    rng = random.Random(len(ev.edges))
    for _ in range(SAMPLE_PATHS):
        node = ev.layers[0][0]
        walk: list[int] = []
        while outgoing[node] and len(walk) < len(ev.layers) - 1:
            step = rng.choice(outgoing[node])
            walk.append(step)
            node = ev.edges[step].dst
        budget -= len(walk)
        if budget < 0:
            break
        paths.append({"number": None, "edges": walk})
    return {"of": None, "paths": paths}


class Session:
    """The engine as the page sees it: named calls, with the last run remembered.

    `call` never raises. Anything that goes wrong comes back as
    ``{"ok": False, "problems": [...]}`` so the page can say so.
    """

    def __init__(self) -> None:
        self.ev: Evolution | None = None
        self.payload: dict[str, Any] = {}

    def call(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        actions: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
            "run": self._run,
            "branchial": self._branchial,
            "export": self._export,
            "card": self._card,
            "random": lambda a: {"ok": True, **random_machine(int(a["seed"]))},
        }
        try:
            return actions[name](args)
        except Exception as exc:
            return {"ok": False, "problems": [str(exc) or type(exc).__name__]}

    def _run(self, args: dict[str, Any]) -> dict[str, Any]:
        payload, ev = run(args["doc"], json.dumps(args["params"]))
        if ev is not None:
            self.ev, self.payload = ev, payload
        return payload

    def _current(self) -> Evolution:
        if self.ev is None:
            raise ValueError("nothing has been run yet")
        return self.ev

    def _branchial(self, args: dict[str, Any]) -> dict[str, Any]:
        """Ties at one step as ``[a, b]`` pairs, empty past the last step."""
        ev, step = self._current(), int(args["step"])
        if not 0 <= step < len(ev.layers):
            return {"ok": True, "edges": []}
        return {"ok": True, "edges": [[a, b] for a, b, _ in branchial_graph(ev, step).edges]}

    def _export(self, args: dict[str, Any]) -> dict[str, Any]:
        """The run as text: ``json``, ``wl``, ``graph`` or ``registers`` (SVG)."""
        ev, kind = self._current(), args["kind"]
        if kind == "json":
            text = dumps(evolution_to_json(ev))
        elif kind == "wl":
            text = to_wl(ev)
        elif kind == "graph":
            text = evolution_svg(ev, upto=args.get("step"))
        else:
            text = probability_plot_svg(self.tables(ev, MAX_PROFILE_ROWS))
        return {"ok": True, "text": text}

    def _card(self, args: dict[str, Any]) -> dict[str, Any]:
        """The picture that goes with a shared link, as SVG."""
        ev, lead = self._current(), self.payload["headline"]
        svg = share_card_svg(
            ev,
            self.tables(ev, 45),
            name=args["name"],
            lead=lead["lead"],
            tail=lead["tail"],
            link=args["link"],
            view=args.get("view", "graph"),
        )
        return {"ok": True, "text": svg}

    @staticmethod
    def tables(ev: Evolution, rows: int) -> list[ProbabilityTable]:
        """The probability plot's data for the steps drawn, up to ``rows``."""
        starts = [ev.nodes[n] for n in ev.layers[0]]
        depth = min(max(len(ev.layers) - 1, 0), rows)
        return probability_profile(ev.machine, starts, depth, MAX_PROFILE_VALUE)


def random_machine(seed: int) -> dict[str, Any]:
    """A random machine worth looking at, found from ``seed`` onward.

    Most random programs stop at once or loop through three states. This
    walks the seeds upward until one branches, stays alive for a while, and
    still fits on a screen. The seed it settled on is part of the name, so
    the same machine can be found again.
    """
    depth = 14
    for offset in range(2000):
        candidate = seed + offset
        machine = machine_from_wfr(random_program(candidate, length=4, n_registers=2), 2)
        start = Config(1, (0, 0))
        ev = evolve(machine, start, max_steps=depth, max_states=400, max_frontier=60)
        widest = max(ev.growth_series())
        if ev.truncation_reason in (None, "max_steps") and widest >= 5 and len(ev.layers) > 10:
            document = MachineDocument(
                machine,
                f"Random machine {candidate}",
                "Four instructions with random registers and random jumps, picked because it"
                " branches and keeps going.",
                start,
            )
            return {"document": machine_to_json(document), "seed": candidate, "max_steps": depth}
    raise RuntimeError("no lively machine nearby")  # pragma: no cover
