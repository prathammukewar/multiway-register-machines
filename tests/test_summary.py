"""The words and numbers the page leads with."""

from fractions import Fraction

import pytest

from mrm import Config, Machine, Rule, evolve
from mrm.builders import fibonacci_machine, grid_paths_machine, random_program
from mrm.machine import machine_from_wfr
from mrm.summary import (
    count_text,
    headline,
    odds_rows,
    ordinal,
    outlook,
    percent_text,
    routes_by_step,
)


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (0, "0"),
        (6765, "6,765"),
        (999_999_999_999, "999,999,999,999"),
        (10**12, "1.0 × 10¹²"),
        (2**60, "1.2 × 10¹⁸"),
        (9_960_000_000_000, "1.0 × 10¹³"),
        (3 * 10**400, "3.0 × 10⁴⁰⁰"),
    ],
)
def test_count_text(value, text):
    assert count_text(value) == text


def test_count_text_with_a_noun():
    assert count_text(1, "path") == "1 path"
    assert count_text(2, "path") == "2 paths"


@pytest.mark.parametrize(
    ("share", "text"),
    [
        (Fraction(0), "0%"),
        (Fraction(1), "100%"),
        (Fraction(1, 3), "33.3%"),
        (Fraction(9999, 10000), "99.99%"),
        (Fraction(1, 10**9), "under 0.0001%"),
        (1 - Fraction(1, 10**9), "over 99.9999%"),
    ],
)
def test_percentages_never_claim_certainty_by_rounding(share, text):
    assert percent_text(share) == text


def test_ordinals():
    assert [ordinal(n) for n in (1, 2, 3, 4, 11, 12, 13, 21, 22, 103, 111)] == [
        "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "103rd", "111th",
    ]  # fmt: skip


def test_finished_graphs_with_loops_say_so():
    def note(*rules):
        ev = evolve(Machine(1, rules, frozenset({9})), Config(1, (0,)))
        result = headline(ev, [1], outlook(ev))
        assert result.lead == "Endless paths"
        return result.note

    stay, stop = Rule("stay", 1, (), (), 1), Rule("stop", 1, (), (), 9)
    trap, spin = Rule("trap", 1, (), (), 2), Rule("spin", 2, (), (), 2)
    assert note(stay, stop) == "A random run still stops every time, after 2 steps on average."
    assert (
        note(stay, stop, trap, spin) == "A random run stops 50.0% of the time and otherwise loops."
    )
    assert note(stay, trap, spin) == "None of them ever stops."


def test_routes_climb_to_the_total():
    ev = evolve(fibonacci_machine(), Config(1, (20,)))
    routes = routes_by_step(ev, [])
    assert routes[0] == 1 and routes[-1] == 6765
    assert routes == sorted(routes)
    grid = evolve(grid_paths_machine(3, 3), Config(1, (0, 0)))
    assert routes_by_step(grid, []) == [1, 2, 4, 8, 14, 20, 20]
    tree = evolve(grid_paths_machine(3, 3), Config(1, (0, 0)), mode="tree")
    assert routes_by_step(tree, [])[-1] == 20


class TestOutlook:
    def test_finished_runs_have_odds_for_all_time(self):
        result = outlook(evolve(fibonacci_machine(), Config(1, (6,))))
        assert (result.stops, result.within) == (1, None)
        assert odds_rows(result) == [("stops", "100%", "1")]

    @pytest.mark.parametrize("seed", range(40))
    def test_capped_runs_match_a_direct_walk(self, seed):
        # Follow every random run step by step, with no graph involved.
        machine = machine_from_wfr(random_program(seed), 2)
        ev = evolve(machine, Config(1, (0, 0)), max_steps=7)
        if not ev.truncated:
            return
        result = outlook(ev)
        assert result.within == 7
        mass, stopped = {Config(1, (0, 0)): Fraction(1)}, Fraction(0)
        for _ in range(8):
            following = {}
            for config, amount in mass.items():
                moves = machine.step(config)
                if not moves:
                    stopped += amount
                for _, successor in moves:
                    share = amount / len(moves)
                    following[successor] = following.get(successor, Fraction(0)) + share
            mass = following
        assert result.stops == stopped

    def test_a_state_cap_shortens_the_claim(self):
        rules = tuple(Rule(f"r{i}", 1, (), (), pc) for i, pc in enumerate((2, 3, 4)))
        ev = evolve(Machine(1, rules, frozenset({2, 3, 4})), Config(1, (0,)), max_states=2)
        assert ev.exact_through() == 0
        assert outlook(ev).stops == 0
