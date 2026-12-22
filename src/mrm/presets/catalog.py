"""How each preset is presented: its group, how deep to run it, what to try.

The machine files hold the mathematics; this table holds everything the
explorer and the command line need around it. Every number quoted here is
checked against the engine in ``tests/test_catalog.py``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

View = Literal["graph", "registers"]


@dataclass(frozen=True)
class Knob:
    """One number worth dragging.

    With ``register`` set it is that register's starting value. Otherwise it
    is the bound in every ``r < bound`` guard, which is how the grid grows.
    """

    label: str
    low: int
    high: int
    register: int | None = None


@dataclass(frozen=True)
class CatalogEntry:
    id: str
    group: str
    max_steps: int = 60
    view: View = "graph"
    hook: str = ""  # a few words under the name in the machine list
    try_next: str = ""
    knob: Knob | None = None


GROUPS = {
    "start": "Start here",
    "paper": "From the paper",
    "arithmetic": "The paper's arithmetic",
    "own": "Your own",
}

CATALOG = (
    CatalogEntry(
        "fibonacci",
        "start",
        hook="6,765 paths, 20 states",
        try_next="Drag k up to 30. That adds ten states, and the paths go from 6,765 to 832,040.",
        knob=Knob("k", 3, 40, register=1),
    ),
    CatalogEntry(
        "grid_paths",
        "start",
        hook="20 paths, 16 states",
        try_next="Drag the size up to 8. There are now 12,870 paths, which is C(16, 8).",
        knob=Knob("size", 1, 8),
    ),
    CatalogEntry(
        "collatz",
        "start",
        hook="3n + 1 and n / 2 every time",
        max_steps=40,
        try_next=(
            "Click a state near the bottom to see every way of reaching it, then switch on "
            "branchial ties to join the states that split from the same parent."
        ),
    ),
    CatalogEntry(
        "collatz_reverse",
        "start",
        hook="numbers that fall to 1",
        max_steps=120,
        try_next="Set the depth to 200. Four more numbers appear: 20, 12, 24 and 40.",
    ),
    CatalogEntry(
        "single_way",
        "paper",
        max_steps=20,
        view="registers",
        try_next=(
            "Open Simple multiway machine next. It is this one with a single extra jump, and "
            "that is enough to make the paths multiply."
        ),
    ),
    CatalogEntry(
        "five_instructions",
        "paper",
        max_steps=8,
        try_next=(
            "Open the program diagrams under the rules and compare the row of boxes with the "
            "circle. The paper prefers the circle for machines with many jumps, like this one."
        ),
    ),
    CatalogEntry(
        "simple",
        "paper",
        max_steps=24,
        try_next=(
            "Switch to the registers view. Register 2 fills up faster than register 1, which "
            "is what the paper reads off its probability plot."
        ),
    ),
    CatalogEntry(
        "complete_graph",
        "paper",
        max_steps=10,
        try_next=(
            "Switch to the registers view and follow the three instructions down the page. "
            "They start out uneven and settle at a third each."
        ),
    ),
    CatalogEntry(
        "halting",
        "paper",
        max_steps=20,
        try_next=(
            "Open Non-halting machine next. The complexity is 1.4142 for both, but after 20 "
            "steps that one has 1,278 paths and this one has 26."
        ),
    ),
    CatalogEntry(
        "non_halting",
        "paper",
        max_steps=20,
        try_next=(
            "Open Halting machine and compare rule i6. That one jump is the only difference "
            "between them."
        ),
    ),
    CatalogEntry(
        "polynomial",
        "paper",
        max_steps=300,
        view="registers",
        try_next="Drag the exponent to 2. The machine then stops with 10, which is 2·2² + 2.",
        knob=Knob("exponent", 0, 3, register=5),
    ),
    CatalogEntry(
        "collatz_forward",
        "paper",
        max_steps=300,
        view="registers",
        try_next="Drag n to 6 and it runs through 6, 3, 10, 5, 16, 8, 4, 2, 1.",
        knob=Knob("n", 1, 6, register=2),
    ),
    CatalogEntry(
        "fibonacci_paper",
        "paper",
        max_steps=250,
        view="registers",
        try_next="Set the depth to 600 and two more numbers appear, 13 and 21.",
    ),
    CatalogEntry(
        "multiply_by_4",
        "arithmetic",
        max_steps=400,
        view="registers",
        try_next="Drag x and register 2 always ends at four times x.",
        knob=Knob("x", 0, 12, register=1),
    ),
    CatalogEntry(
        "divide_by_4",
        "arithmetic",
        max_steps=400,
        view="registers",
        try_next=(
            "Drag x from 7 to 8. The result goes from 2 to 3, because a new group of four is "
            "counted before the machine checks that anything is left."
        ),
        knob=Knob("x", 0, 20, register=1),
    ),
    CatalogEntry(
        "multiply",
        "arithmetic",
        max_steps=400,
        view="registers",
        try_next="Drag x up to 6. Register 4 ends at 24 and register 2 gets its 4 back.",
        knob=Knob("x", 0, 8, register=1),
    ),
    CatalogEntry(
        "power",
        "arithmetic",
        max_steps=600,
        view="registers",
        try_next="Drag the exponent up to 3. Register 1 ends at 16, which is 2·2³.",
        knob=Knob("exponent", 0, 3, register=5),
    ),
    CatalogEntry(
        "add",
        "arithmetic",
        max_steps=400,
        view="registers",
        try_next="Drag x. Register 1 drains into register 2, two steps for each unit.",
        knob=Knob("x", 0, 12, register=1),
    ),
    CatalogEntry(
        "subtract",
        "arithmetic",
        max_steps=400,
        view="registers",
        try_next="Drag x. Both registers go down together, and register 2 ends at 5 − x.",
        knob=Knob("x", 0, 5, register=1),
    ),
    CatalogEntry(
        "custom",
        "own",
        try_next=(
            "Add a rule that jumps from 1 back to 1 without changing anything. Now some paths "
            "never end, and the odds of stopping change with them."
        ),
    ),
)

BY_ID = {entry.id: entry for entry in CATALOG}
