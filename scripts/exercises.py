"""The exercises page: short problems whose answers open as live machines.

Each answer is an actual machine, and ``tests/test_exercises.py`` runs it, so
a number printed here is one the engine agrees with.
"""

from __future__ import annotations

from dataclasses import dataclass
from html import escape

from mrm import Condition, Config, Machine, Rule, Update
from mrm.serialize import MachineDocument
from mrm.weblink import explorer_link


@dataclass(frozen=True)
class Exercise:
    title: str
    problem: str
    start: str  # the catalog machine to begin with
    answer: str
    solution: MachineDocument
    sentence: str  # what the page says about the solution
    max_steps: int = 60


def take(amount: int, least: int) -> Rule:
    return Rule(f"take{amount}", 1, (Condition(1, ">=", least),), (Update(1, -amount),), 1)


def pick(position: int, amount: int) -> tuple[Rule, Rule]:
    return (
        Rule(f"use{amount}", position, (), (Update(1, amount),), position + 1),
        Rule(f"skip{amount}", position, (), (), position + 1),
    )


GRID = Machine(
    2,
    (
        Rule("right", 1, (Condition(1, "<", 4),), (Update(1, 1),), 1),
        Rule("up", 1, (Condition(2, "<", 4),), (Update(2, 1),), 1),
    ),
)
TRIBONACCI = Machine(1, (take(1, 4), take(2, 4), take(3, 4)))
COIN = Machine(
    1, (Rule("tails", 1, (), (), 1), Rule("heads", 1, (), (), 2)), halt_pcs=frozenset({2})
)
SUBSET = Machine(
    1,
    (*pick(1, 3), *pick(2, 5), *pick(3, 8), Rule("check", 4, (Condition(1, "==", 8),), (), 5)),
    halt_pcs=frozenset({5}),
)
EVEN = Machine(
    1,
    (Rule("two", 1, (Condition(1, ">=", 2),), (Update(1, -2),), 1),
     Rule("done", 1, (Condition(1, "==", 0),), (), 2)),
    halt_pcs=frozenset({2}),
)  # fmt: skip

EXERCISES = (
    Exercise(
        "Count before you look",
        "Grid paths walks across a 3 by 3 grid in 20 ways. How many ways are there across a"
        " 4 by 4 grid, and how many states will the merged graph have? Write both down, then"
        " drag the size to 4.",
        "grid_paths",
        "Each path takes 8 steps, and 4 of them go right, so there are C(8, 4) = 70. A state is a"
        " point of the grid, and a 4 by 4 grid has 5 times 5 = 25 of them.",
        MachineDocument(GRID, "Grid paths, 4 by 4", None, Config(1, (0, 0))),
        "70 paths through 25 states",
    ),
    Exercise(
        "One more rule",
        "The Fibonacci machine may take 1 or 2 from its register. Give it a third choice, taking 3,"
        " and let it stop at 1, 2 or 3. How does the count of paths from k depend on the counts"
        " before it? What is it from 10?",
        "fibonacci",
        "The first step leaves k − 1, k − 2 or k − 3, so the count from k is the sum of the three"
        " counts before it. From 1, 2 and 3 there is one path each, and that gives 1, 1, 1, 3, 5,"
        " 9, 17, 31, 57, 105. All three rules need r1 to be at least 4.",
        MachineDocument(TRIBONACCI, "Take one, two or three", None, Config(1, (10,))),
        "105 paths through 10 states",
    ),
    Exercise(
        "Endless paths that always stop",
        "Build a machine that has infinitely many paths, yet stops with certainty when it picks"
        " its rules at random. How many steps does it take on average?",
        "custom",
        "Toss a coin until it lands on heads. One rule stays at instruction 1 and the other goes to"
        " 2, where the machine stops. There is a path for every number of tails, but tossing"
        " tails forever has probability 0. It takes 2 steps on average.",
        MachineDocument(COIN, "Toss until heads", None, Config(1, (0,))),
        "Endless paths through 2 states",
    ),
    Exercise(
        "Guess, then check",
        "Which of the numbers 3, 5 and 8 can be added to make 8? Build a machine that guesses, by"
        " using or skipping each number in turn, and then checks the total. How can you read the"
        " answer from the graph?",
        "custom",
        "At instructions 1, 2 and 3 the machine either adds the number or skips it. Instruction 4"
        " goes on only if the register holds 8. Two paths get past it, one that uses 8 alone and"
        " one that uses 3 and 5. This is how a nondeterministic machine solves a search problem."
        " Three numbers give 2 × 2 × 2 = 8 guesses, and each new number doubles them.",
        MachineDocument(SUBSET, "Make 8 from 3, 5 and 8", None, Config(1, (0,))),
        "8 paths through 15 states",
    ),
    Exercise(
        "Same score, different growth",
        "Open the halting machine, then the non-halting one. The article's complexity gives both"
        " 1.4142. Compare the path growth per step under Numbers. Which rule makes the"
        " difference, and why does the score miss it?",
        "halting",
        "Only instruction 6 differs. In the first machine every path that reaches it ends, and each"
        " step multiplies the count by about 1.18. In the second those paths go back to 1, and"
        " each step multiplies it by about 1.43. The score looks at each instruction once and"
        " never asks how often paths arrive there.",
        MachineDocument(EVEN, "Is it even?", None, Config(1, (0,))),
        "",
    ),
)


def exercises_page(template: str, site: str) -> str:
    """The body of the page, set into the site's own header and styles."""
    parts = []
    for number, exercise in enumerate(EXERCISES, start=1):
        link = explorer_link(exercise.solution, max_steps=exercise.max_steps, base=site)
        opened = f'<p><a href="{escape(link)}">Open the answer</a></p>' if exercise.sentence else ""
        parts.append(
            f"<section><h2>{number}. {escape(exercise.title)}</h2>"
            f"<p>{escape(exercise.problem)}</p>"
            f'<p><a href="../{exercise.start}/">Open the machine to start from</a></p>'
            f"<details><summary>Answer</summary><p>{escape(exercise.answer)}</p>{opened}</details>"
            "</section>"
        )
    return template.replace("{{EXERCISES}}", "\n".join(parts))
