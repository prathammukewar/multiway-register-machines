"""What a run amounts to, in words.

The explorer leads every machine with one sentence, like "6,765 paths through
20 states", and a line under it that says what the numbers mean. Both are
worked out here from the evolution itself, so the page, the share cards, and
the command line all say the same thing about the same run.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from fractions import Fraction
from math import comb

from . import builders
from .analysis import absorption, absorption_time_distribution
from .counting import continuations, path_counts, strongly_connected_components, successor_lists
from .evolve import Evolution
from .machine import Config, Machine, machine_from_wfr

SUPERSCRIPT = str.maketrans("0123456789", "⁰¹²³⁴⁵⁶⁷⁸⁹")


@dataclass(frozen=True)
class Headline:
    """The result of a run: ``lead`` is the figure, ``tail`` finishes the sentence."""

    lead: str
    tail: str
    note: str = ""

    @property
    def sentence(self) -> str:
        return f"{self.lead} {self.tail}"


def count_text(value: int, noun: str = "", plural: str | None = None) -> str:
    """A count with separators, in scientific form once nobody could read it."""
    if value < 10**12:
        number = f"{value:,}"
    else:
        exponent = len(str(value)) - 1
        tenths = (value * 10 + 10**exponent // 2) // 10**exponent
        if tenths == 100:
            tenths, exponent = 10, exponent + 1
        number = f"{tenths // 10}.{tenths % 10} × 10{str(exponent).translate(SUPERSCRIPT)}"
    if not noun:
        return number
    return f"{number} {noun if value == 1 else plural or noun + 's'}"


def decimal_text(value: Fraction) -> str:
    """Two decimals at most, without trailing zeros."""
    return f"{float(value):,.2f}".rstrip("0").rstrip(".")


def percent_text(share: Fraction) -> str:
    """A percentage that never rounds an uncertain outcome to 0% or 100%."""
    if share == 0:
        return "0%"
    if share == 1:
        return "100%"
    value = float(share) * 100
    for digits in (1, 2, 3, 4):
        text = f"{value:.{digits}f}"
        if 0 < float(text) < 100:
            return f"{text}%"
    return "over 99.9999%" if value > 50 else "under 0.0001%"


def ordinal(n: int) -> str:
    suffix = "th" if n % 100 in (11, 12, 13) else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def routes_by_step(ev: Evolution, frontier_totals: list[int]) -> list[int]:
    """Distinct paths the graph holds once each step has been drawn.

    When every path ends, this climbs to the number of complete paths. When
    some never do, there is no such total, so it counts the paths of exactly
    that many steps.
    """
    if ev.truncated or continuations(ev) is None:
        return frontier_totals[: len(ev.layers)]
    counts = path_counts(ev)
    ended = 0
    out = []
    for layer in ev.layers:
        here = sum(c for n in layer if isinstance(c := counts[n], int))
        out.append(ended + here)
        ended += sum(c for n in layer if n in ev.terminals and isinstance(c := counts[n], int))
    return out


@dataclass(frozen=True)
class Outlook:
    """What a run that picks among its branches at random will do.

    For a finished evolution ``stops`` and ``loops`` are the odds over all
    time and add up to 1. For one a cap cut short they would depend on the
    missing part, so ``stops`` is instead the share of runs that stop within
    ``within`` steps, which the graph does determine exactly.
    """

    stops: Fraction
    loops: Fraction
    going: Fraction
    within: int | None
    expected_steps: Fraction | None


def outlook(ev: Evolution) -> Outlook:
    """The stopping odds that this evolution settles, and nothing more."""
    if not ev.truncated:
        result = absorption(ev)
        return Outlook(
            stops=result.halting_probability,
            loops=result.never_halting,
            going=Fraction(0),
            within=None,
            expected_steps=result.expected_steps,
        )
    steps = ev.exact_through()
    stopped = sum(absorption_time_distribution(ev, steps).probabilities, Fraction(0))
    return Outlook(stopped, Fraction(0), 1 - stopped, steps, None)


def headline(ev: Evolution, frontier_totals: list[int], odds: Outlook | None = None) -> Headline:
    """The one-sentence result of an evolution, plus a line of context."""
    steps = max(len(ev.layers) - 1, 0)
    succ = successor_lists(ev)
    note = _known_result(ev)
    if all(len(targets) <= 1 for targets in succ.values()) and len(ev.layers[0]) == 1:
        return _single_path(ev, steps, note)
    states = count_text(len(ev.nodes), "state")
    ways = continuations(ev)
    if ways is not None and not ev.truncated:
        total = sum(ways[root] for root in ev.layers[0])
        tail = f"through {states}" if ev.mode == "states" else "drawn one by one"
        return Headline(count_text(total, "path"), tail, note)
    if not ev.truncated:
        return Headline("Endless paths", f"through {states}", note or _loop_note(odds))
    reached = min(steps, len(frontier_totals) - 1)
    live = frontier_totals[reached]
    tail = f"after {count_text(reached, 'step')}"
    if ev.mode == "states":
        tail += f", through {states}"
    if not note and odds is not None and odds.within is not None:
        note = "None of them has stopped yet."
        if odds.stops:
            within = "by then" if odds.within == reached else f"within {odds.within} steps"
            note = f"{percent_text(odds.stops)} of random runs have stopped {within}."
    return Headline(count_text(live, "path"), tail, note)


def _loop_note(odds: Outlook | None) -> str:
    """What a random run does in a finished graph that contains a loop."""
    if odds is None:
        return ""
    if odds.stops == 1:
        steps = decimal_text(odds.expected_steps or Fraction(0))
        return f"A random run still stops every time, after {steps} steps on average."
    if odds.stops:
        return f"A random run stops {percent_text(odds.stops)} of the time and otherwise loops."
    return "None of them ever stops."


def _single_path(ev: Evolution, steps: int, note: str) -> Headline:
    if ev.terminals and not ev.truncated:
        end = ev.nodes[next(iter(ev.terminals))]
        if not note:
            note = f"It stops at instruction {end.pc} with {_registers(end)}."
        return Headline("One path", f"that stops after {count_text(steps, 'step')}", note)
    if ev.truncated:
        return Headline("One path", f"still going after {count_text(steps, 'step')}", note)
    loop = max(len(c) for c in strongly_connected_components(list(ev.nodes), successor_lists(ev)))
    entered = len(ev.nodes) - loop
    tail = f"into a loop of {count_text(loop, 'state')}"
    if entered:
        tail += f" after {count_text(entered, 'step')}"
    return Headline("One path", tail, note)


def _registers(config: Config) -> str:
    parts = [f"r{i} = {value}" for i, value in enumerate(config.registers, start=1)]
    return ", ".join(parts)


def _compiled(program: builders.RawProgram, n_registers: int) -> Machine:
    return machine_from_wfr(program, n_registers)


def _known_result(ev: Evolution) -> str:
    """What the numbers mean, for machines whose answer has a name."""
    rules = ev.machine.rules
    start = ev.nodes[ev.layers[0][0]]
    regs = start.registers
    finished = not ev.truncated
    if rules == builders.fibonacci_machine().rules and start.pc == 1 and finished:
        k = regs[0]
        ways = continuations(ev)
        if k >= 3 and ways is not None:
            total = ways[ev.layers[0][0]]
            name = f"{total:,} is the {ordinal(k)} Fibonacci number."
            if ev.mode == "tree":
                return f"{name} Merge the boxes that repeat and only {k} are left."
            return (
                f"{name} Recursion repeats the same work, and merging the repeats leaves"
                " one state for each value of k."
            )
    grid = _grid_size(ev.machine)
    if grid is not None and start == Config(1, (0, 0)) and finished:
        m, n = grid
        return (
            f"{comb(m + n, m):,} is C({m + n}, {m}), the ways to choose which {m} of the"
            f" {m + n} steps go right."
        )
    if ev.machine.rules == builders.collatz_reverse_machine().rules:
        found = _readings(ev, 1, {2}, 1)
        if len(found) > 1:
            return f"{len(found)} numbers so far: {_listed(sorted(found))}."
    if rules == _compiled(builders.collatz_instructions(), 2).rules and start.pc == 8:
        found = _readings(ev, 8, {1}, 2)
        if len(found) > 1:
            return f"{len(found)} numbers finished so far: {_listed(sorted(found))}."
    if rules == _compiled(builders.SIMPLE_MRM, 2).rules and ev.truncated and start.pc == 1:
        return (
            "Every round takes 3 or 4 steps, so each count is the one from 3 steps before plus"
            " the one from 4 steps before."
        )
    if rules == _compiled(builders.COMPLETE_GRAPH, ev.machine.n_registers).rules and ev.truncated:
        steps = len(ev.layers) - 1
        return f"That is 2{_power(steps)}, since every step doubles the paths."
    if rules == builders.collatz_forward_machine().rules and start.pc == 8:
        found = _readings(ev, 8, {1}, 2)
        if finished and 1 in found:
            return f"Read register 2 whenever a number is finished: {_listed(found)}."
        return f"The numbers so far: {_listed(found)}."
    return _known_program(ev, regs)


def _known_program(ev: Evolution, regs: tuple[int, ...]) -> str:
    rules = ev.machine.rules
    if rules == _compiled(builders.fibonacci_instructions(), 4).rules:
        found = _readings(ev, 1, {3, 4}, 1)
        if len(found) > 1 and regs == (1, 1, 0, 0):
            return f"Register 1 has held {_listed(found)} at the start of each round."
    if ev.truncated or len(ev.terminals) != 1:
        return ""
    end = ev.nodes[next(iter(ev.terminals))].registers
    if rules == _compiled(builders.polynomial_creater(), 5).rules and regs[2:4] == (0, 0):
        c, x, _, _, y = regs
        return f"Register 1 ends at {end[0]:,}, which is {c}·{x}{_power(y)} + {x}."
    if rules == _compiled(builders.power(), 5).rules and regs[2:4] == (0, 0):
        c, x, _, _, y = regs
        return f"Register 1 ends at {end[0]:,}, which is {c}·{x}{_power(y)}."
    if rules == _compiled(builders.multiply(), 4).rules and regs[2:] == (0, 0):
        return f"Register 4 ends at {end[3]:,}, which is {regs[0]} × {regs[1]}."
    if rules == _compiled(builders.scalar(4), 2).rules and regs[1] == 0:
        return f"Register 2 ends at {end[1]:,}, which is {regs[0]} × 4."
    if rules == _compiled(builders.divide(4), 2).rules and regs[1] == 0:
        return f"Register 2 ends at {end[1]:,}, one more than the whole fours in {regs[0]}."
    if rules == _compiled(builders.add(), 2).rules:
        return f"Register 2 ends at {end[1]:,}, which is {regs[0]} + {regs[1]}."
    if rules == _compiled(builders.subtract(), 2).rules and regs[1] >= regs[0]:
        return f"Register 2 ends at {end[1]:,}, which is {regs[1]} − {regs[0]}."
    return ""


def _power(exponent: int) -> str:
    return str(exponent).translate(SUPERSCRIPT)


def _grid_size(machine: Machine) -> tuple[int, int] | None:
    """The bounds of a grid-paths machine, if that is what this is."""
    if machine.n_registers != 2 or len(machine.rules) != 2:
        return None
    bounds = [rule.guard[0].value for rule in machine.rules if len(rule.guard) == 1]
    if len(bounds) != 2 or min(bounds) < 1:
        return None
    m, n = bounds
    return (m, n) if machine.rules == builders.grid_paths_machine(m, n).rules else None


def _readings(ev: Evolution, pc: int, empty: set[int], register: int) -> list[int]:
    """One register's value at every state at ``pc`` with the ``empty`` registers at 0."""
    return [
        config.registers[register - 1]
        for layer in ev.layers
        for config in (ev.nodes[n] for n in layer)
        if config.pc == pc and all(config.registers[r - 1] == 0 for r in empty)
    ]


def _listed(values: list[int], limit: int = 16) -> str:
    shown = ", ".join(f"{v:,}" for v in values[:limit])
    return f"{shown} and {len(values) - limit} more" if len(values) > limit else shown


def growth_per_step(totals: list[int]) -> float | None:
    """The factor by which paths multiplied, on average, at each step taken.

    The article's complexity estimates this number from the program alone, so
    the two are worth reading side by side.
    """
    steps = len(totals) - 1
    return math.exp(math.log(totals[-1]) / steps) if steps > 0 and totals[-1] > 0 else None


def odds_rows(odds: Outlook) -> list[tuple[str, str, str]]:
    """Rows for "what a random run does": label, share, exact fraction."""
    if odds.within is not None:
        steps = count_text(odds.within, "step")
        shares = [(f"stops within {steps}", odds.stops), ("keeps going past that", odds.going)]
    else:
        shares = [("stops", odds.stops), ("loops forever", odds.loops)]
    return [
        (label, percent_text(share), str(share))
        for label, share in shares
        if share or label.startswith("stops")
    ]
