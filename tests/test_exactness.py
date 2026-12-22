"""Exact results checked against slow, obvious versions of the same thing."""

from fractions import Fraction
from itertools import combinations, pairwise

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from mrm import (
    Condition,
    Config,
    Machine,
    PathCount,
    Rule,
    Update,
    absorption,
    absorption_time_distribution,
    branchial_graph,
    evolve,
    load_preset,
    machine_from_wfr,
    path_at,
    probability_profile,
    probability_table,
    terminal_path_counts,
)
from mrm.builders import collatz_instructions, fibonacci_machine, random_program
from mrm.counting import continuations, successor_lists

seeds = st.integers(min_value=0, max_value=5000)


def random_machine(seed: int) -> Machine:
    return machine_from_wfr(random_program(seed), 2)


def dense_visits(ev):
    """Expected visits per node by plain Gaussian elimination on every node."""
    nodes = list(ev.nodes)
    pos = {n: i for i, n in enumerate(nodes)}
    succ = successor_lists(ev)
    size = len(nodes)
    rows = [[Fraction(int(i == j)) for j in range(size)] + [Fraction(0)] for i in range(size)]
    for root in ev.layers[0]:
        rows[pos[root]][size] += Fraction(1, len(ev.layers[0]))
    for n in nodes:
        for w in succ[n]:
            rows[pos[w]][pos[n]] -= Fraction(1, len(succ[n]))
    for col in range(size):
        pivot = next(r for r in range(col, size) if rows[r][col] != 0)
        rows[col], rows[pivot] = rows[pivot], rows[col]
        inverse = 1 / rows[col][col]
        rows[col] = [x * inverse for x in rows[col]]
        for r in range(size):
            if r != col and rows[r][col] != 0:
                factor = rows[r][col]
                rows[r] = [a - factor * b for a, b in zip(rows[r], rows[col], strict=True)]
    return {n: rows[pos[n]][size] for n in nodes}


class TestInterruptedNodes:
    def three_way(self) -> Machine:
        rules = tuple(Rule(name, 1, (), (), pc) for name, pc in (("a", 2), ("b", 3), ("c", 4)))
        return Machine(1, rules, frozenset({2, 3}))

    def test_missing_branches_count_as_unresolved(self):
        # Only one of three equally likely branches fits under the cap.
        ev = evolve(self.three_way(), Config(1, (0,)), max_states=2)
        assert ev.missing_branches() == {1: 2}
        result = absorption(ev)
        assert result.halting_probability == Fraction(1, 3)
        assert result.unresolved == Fraction(2, 3)

    def test_time_distribution_agrees(self):
        ev = evolve(self.three_way(), Config(1, (0,)), max_states=2)
        dist = absorption_time_distribution(ev)
        assert dist.probabilities[1] == Fraction(1, 3)
        assert dist.tail == Fraction(2, 3)

    def test_nothing_missing_without_a_state_cap(self):
        assert evolve(self.three_way(), Config(1, (0,))).missing_branches() == {}
        assert evolve(self.three_way(), Config(1, (0,)), max_steps=0).missing_branches() == {}


@settings(max_examples=60, deadline=None)
@given(seeds, st.integers(1, 9), st.integers(1, 40), st.sampled_from(["states", "tree"]))
def test_probability_is_conserved_under_any_cap(seed, steps, states, mode):
    ev = evolve(
        random_machine(seed), Config(1, (0, 0)), mode=mode, max_steps=steps, max_states=states
    )
    result = absorption(ev)
    assert result.halting_probability + result.never_halting + result.unresolved == 1
    dist = absorption_time_distribution(ev, 12)
    assert sum(dist.probabilities, Fraction(0)) + dist.tail == 1


@settings(max_examples=40, deadline=None)
@given(seeds, st.integers(1, 40))
def test_a_cap_never_raises_the_halting_odds(seed, states):
    machine = random_machine(seed)
    full = absorption(evolve(machine, Config(1, (0, 0)), max_steps=9))
    capped = absorption(evolve(machine, Config(1, (0, 0)), max_steps=9, max_states=states))
    assert capped.halting_probability <= full.halting_probability


class TestSparseElimination:
    @pytest.mark.parametrize("steps", [14, 20, 28])
    def test_matches_dense_elimination_on_the_collatz_machine(self, steps):
        machine = machine_from_wfr(collatz_instructions(), 2)
        ev = evolve(machine, Config(8, (0, 5)), max_steps=steps)
        result = absorption(ev)
        visits = dense_visits(ev)
        assert result.unresolved == sum((visits[n] for n in ev.terminals), Fraction(0))

    @settings(max_examples=60, deadline=None)
    @given(st.data())
    def test_matches_dense_elimination_on_random_walks(self, data):
        # Walks on a short line that may step off the end, with random extra jumps.
        size = data.draw(st.integers(2, 7))
        rules = [Rule("end", size, (), (), size + 1)]
        for pc in range(1, size + 1):
            for j in range(data.draw(st.integers(1, 3))):
                rules.append(Rule(f"r{pc}_{j}", pc, (), (), data.draw(st.integers(1, size))))
            if pc < size:
                rules.append(Rule(f"on{pc}", pc, (), (), pc + 1))
        ev = evolve(Machine(1, tuple(rules), frozenset({size + 1})), Config(1, (0,)))
        result = absorption(ev)
        visits = dense_visits(ev)
        assert result.halting_probability == 1
        assert result.expected_steps == sum(
            (v for n, v in visits.items() if n not in ev.terminals), Fraction(0)
        )


@settings(max_examples=50, deadline=None)
@given(seeds, st.integers(1, 7), st.sampled_from(["states", "tree"]))
def test_branchial_graph_matches_the_definition(seed, step, mode):
    ev = evolve(random_machine(seed), Config(1, (0, 0)), mode=mode, max_steps=7)
    if step >= len(ev.layers):
        return
    layer, previous = ev.layers[step], set(ev.layers[step - 1])
    parents = {n: {e.src for e in ev.edges if e.dst == n and e.src in previous} for n in layer}
    expected = [(a, b, None) for a, b in combinations(layer, 2) if parents[a] & parents[b]]
    assert list(branchial_graph(ev, step).edges) == expected


@settings(max_examples=40, deadline=None)
@given(seeds, st.integers(0, 7), st.integers(1, 12))
def test_profile_equals_the_tree_tables(seed, depth, max_value):
    machine = random_machine(seed)
    start = Config(1, (0, 0))
    tree = evolve(machine, start, mode="tree", max_steps=depth)
    profile = probability_profile(machine, start, depth, max_value)
    expected = [probability_table(tree, t, max_value) for t in range(depth + 1)]
    assert profile == [table for table in expected if table is not None]


def test_profile_reaches_depths_the_tree_cannot():
    doc = load_preset("complete_graph")
    assert doc.initial is not None
    profile = probability_profile(doc.machine, doc.initial, 200)
    assert len(profile) == 201  # a tree this deep would have 2**200 leaves
    assert sum(profile[-1].pc_probs) == 1


class TestNumberedPaths:
    def test_every_index_is_a_different_complete_path(self):
        ev = evolve(fibonacci_machine(), Config(1, (9,)))
        total = sum(terminal_path_counts(ev).values())
        ways = continuations(ev)
        assert ways is not None and ways[1] == total == 34
        paths = {tuple(path_at(ev, i)) for i in range(total)}
        assert len(paths) == total
        for path in paths:
            edges = [ev.edges[i] for i in path]
            assert edges[0].src == 1
            assert edges[-1].dst in ev.terminals
            assert all(a.dst == b.src for a, b in pairwise(edges))

    def test_out_of_range_and_cyclic_graphs(self):
        ev = evolve(fibonacci_machine(), Config(1, (5,)))
        with pytest.raises(IndexError):
            path_at(ev, 5)
        with pytest.raises(IndexError):
            path_at(ev, -1)
        loop = Machine(1, (Rule("spin", 1, (), (), 1),))
        with pytest.raises(ValueError, match="cycle"):
            path_at(evolve(loop, Config(1, (0,))), 0)


def test_rule_ids_are_escaped_in_text_exports():
    from mrm.export import to_dot, to_wl

    machine = Machine(1, (Rule('say "hi" \\ bye', 1, (Condition(1, "<", 1),), (Update(1, 1),), 2),))
    ev = evolve(machine, Config(1, (0,)))
    assert '[label="say \\"hi\\" \\\\ bye"]' in to_dot(ev)
    assert '{1, 2, "say \\"hi\\" \\\\ bye"}' in to_wl(ev)


def test_huge_programs_still_have_a_complexity():
    from mrm.machine import Instruction, complexity

    program = [Instruction(1, "inc", tuple(range(1, 11)))] * 400
    assert complexity(program) == pytest.approx(10)


def test_evolution_repr_is_one_line_and_notebooks_get_a_picture():
    ev = evolve(fibonacci_machine(), Config(1, (20,)))
    assert repr(ev) == "<Evolution mode=states nodes=20 edges=36 steps=10>"
    svg = ev._repr_svg_()
    assert svg is not None and svg.startswith("<svg")
    assert not any(isinstance(c, PathCount) for c in terminal_path_counts(ev).values())
