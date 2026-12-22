"""Quantitative analysis of multiway evolutions.

All exact (rational arithmetic, no floating point until the caller asks for
it) and deterministic:

* `absorption` treats the states graph as a Markov chain in which every
  applicable rule is taken with equal probability, and computes the exact
  probability of ending in each terminal configuration, the probability of
  running forever, and the expected number of steps to termination. This
  makes precise the intuition behind the WFR probability plots: those tables
  are the transient distribution of the same chain.

* `probability_table` ports the WFR ``MRMProbList``: the distribution of the
  program counter and the tail distribution of each register across the
  frontier at a given depth, weighted by path multiplicity.
  `probability_profile` gives the same tables for every depth at once and
  carries path counts per configuration instead of listing paths, so its cost
  follows the number of distinct configurations and not the number of paths.

* `reconvergence` measures how often the two sides of a multiway branch meet
  again within a bounded number of steps. A machine whose branches always
  reconverge has a states graph that stays narrow no matter how bushy the
  tree is; this is the property state merging exploits.
"""

from __future__ import annotations

import heapq
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from fractions import Fraction

from .counting import strongly_connected_components, successor_lists
from .evolve import Evolution, NodeId, TerminalKind
from .machine import Config, Machine


@dataclass(frozen=True)
class AbsorptionResult:
    """Exact absorption analysis of a states-mode evolution.

    ``terminal_probabilities[t]`` is the probability of halting in terminal
    node ``t``. ``never_halting`` is the mass trapped in closed cycles.
    ``unresolved`` is the mass that reached configurations or branches the
    caps cut off, so it is zero exactly when the evolution is complete. ``expected_steps``
    is the mean number of rule applications before termination, or ``None``
    when it is not defined (some mass never halts or is unresolved).
    """

    terminal_probabilities: dict[NodeId, Fraction]
    never_halting: Fraction
    unresolved: Fraction
    expected_steps: Fraction | None

    @property
    def halting_probability(self) -> Fraction:
        return sum(self.terminal_probabilities.values(), Fraction(0))


def absorption(ev: Evolution) -> AbsorptionResult:
    """Solve the uniform-branching Markov chain of an evolution exactly.

    Every applicable rule of a node (with multiplicity) is taken with equal
    probability. Terminal nodes absorb. The system is solved by processing
    strongly connected components in topological order; acyclic regions cost
    linear time and each cyclic component is solved by sparse elimination
    over rationals, so results are exact. If a cap interrupted a node halfway
    through its branches, the share of the missing ones counts as unresolved.
    """
    succ = successor_lists(ev)
    missing = ev.missing_branches()
    outdeg = {n: len(succ[n]) + missing.get(n, 0) for n in ev.nodes}
    visits: dict[NodeId, Fraction] = dict.fromkeys(ev.nodes, Fraction(0))
    inflow: dict[NodeId, Fraction] = dict.fromkeys(ev.nodes, Fraction(0))
    roots = ev.layers[0]
    for root in roots:
        inflow[root] += Fraction(1, len(roots))

    never_halting = Fraction(0)
    components = strongly_connected_components(list(ev.nodes), succ)
    for component in reversed(components):  # topological order
        members = set(component)
        cyclic = len(component) > 1 or component[0] in succ[component[0]]
        if not cyclic:
            v = component[0]
            visits[v] = inflow[v]
            if outdeg[v]:
                share = visits[v] / outdeg[v]
                for w in succ[v]:
                    inflow[w] += share
            continue
        leaves = any(m in missing for m in component) or any(
            w not in members for m in component for w in succ[m]
        )
        if not leaves:
            never_halting += sum((inflow[m] for m in component), Fraction(0))
            continue
        solved = _solve_component(component, succ, outdeg, inflow)
        for m, value in solved.items():
            visits[m] = value
            share = value / outdeg[m]
            for w in succ[m]:
                if w not in members:
                    inflow[w] += share

    terminal_probabilities: dict[NodeId, Fraction] = {}
    unresolved = Fraction(0)
    for node, kind in ev.terminals.items():
        if kind is TerminalKind.CUTOFF:
            unresolved += visits[node]
        else:
            terminal_probabilities[node] = visits[node]
    for node, count in missing.items():
        unresolved += visits[node] * Fraction(count, outdeg[node])

    expected: Fraction | None = None
    if never_halting == 0 and unresolved == 0 and not ev.truncated:
        expected = sum((visits[n] for n in ev.nodes if outdeg[n]), Fraction(0))
    return AbsorptionResult(
        terminal_probabilities=terminal_probabilities,
        never_halting=never_halting,
        unresolved=unresolved,
        expected_steps=expected,
    )


def _solve_component(
    component: list[NodeId],
    succ: dict[NodeId, list[NodeId]],
    outdeg: dict[NodeId, int],
    inflow: dict[NodeId, Fraction],
) -> dict[NodeId, Fraction]:
    """Solve ``x = inflow + P_internal x`` for one open cyclic component.

    States are eliminated one at a time, cheapest first (fewest neighbors),
    and then filled back in reverse. Evolution graphs are close to chains, so
    the rows stay short and this is far quicker than dense elimination. The
    component leaks mass somewhere, so no self-loop ever reaches weight one
    and every division below is safe.
    """
    zero = Fraction(0)
    # into[i][j] is the weight of x_j in the equation for x_i.
    into: dict[NodeId, dict[NodeId, Fraction]] = {m: {} for m in component}
    out: dict[NodeId, set[NodeId]] = {m: set() for m in component}
    for j in component:
        share = Fraction(1, outdeg[j])
        for i in succ[j]:
            if i in into:
                into[i][j] = into[i].get(j, zero) + share
                out[j].add(i)
    constant = {m: inflow[m] for m in component}
    rank = {m: i for i, m in enumerate(component)}

    def cost(m: NodeId) -> int:
        return len(into[m]) * len(out[m])

    queue = [(cost(m), rank[m], m) for m in component]
    heapq.heapify(queue)
    eliminated: list[tuple[NodeId, Fraction, dict[NodeId, Fraction]]] = []
    while queue:
        listed, _, k = heapq.heappop(queue)
        if k not in into:
            continue
        if listed != cost(k):  # its neighborhood changed since it was listed
            heapq.heappush(queue, (cost(k), rank[k], k))
            continue
        row = into.pop(k)
        scale = 1 / (1 - row.pop(k, zero))
        base = constant[k] * scale
        row = {j: weight * scale for j, weight in row.items()}
        for j in row:
            out[j].discard(k)
        for i in out.pop(k):
            if i == k:
                continue
            weight = into[i].pop(k)
            constant[i] += weight * base
            for j, value in row.items():
                into[i][j] = into[i].get(j, zero) + weight * value
                out[j].add(i)
        eliminated.append((k, base, row))

    solved: dict[NodeId, Fraction] = {}
    for k, base, row in reversed(eliminated):
        solved[k] = base + sum((w * solved[j] for j, w in row.items()), zero)
    return {m: solved[m] for m in component}


@dataclass(frozen=True)
class ProbabilityTable:
    """The WFR ``MRMProbList`` tables at one depth, as exact rationals.

    ``pc_probs[i - 1]`` is the fraction of depth-``t`` paths sitting at
    program counter ``i`` (up to the largest pc observed). ``register_tails
    [j - 1][k - 1]`` is the fraction of paths whose register ``j`` is at
    least ``k``, for ``k`` up to ``max_value``.
    """

    depth: int
    pc_probs: tuple[Fraction, ...]
    register_tails: tuple[tuple[Fraction, ...], ...]


def probability_table(ev: Evolution, depth: int, max_value: int = 20) -> ProbabilityTable | None:
    """Frontier statistics at ``depth`` for a tree-mode evolution.

    Matches ``MRMProbList`` including its conventions: path-multiplicity
    weighting, pc range up to the per-depth maximum, and tail (not point)
    distributions for registers. Returns ``None`` where the WFR returns an
    empty list because the frontier is empty.
    """
    if ev.mode != "tree":
        raise ValueError("probability_table needs a tree-mode evolution")
    if depth < 0:
        raise ValueError(f"depth must be non-negative, got {depth}")
    if depth >= len(ev.layers) or not ev.layers[depth]:
        return None
    counts: dict[Config, int] = {}
    for node in ev.layers[depth]:
        counts[ev.nodes[node]] = counts.get(ev.nodes[node], 0) + 1
    return table_from_counts(depth, counts, ev.machine.n_registers, max_value)


def table_from_counts(
    depth: int, counts: Mapping[Config, int], n_registers: int, max_value: int
) -> ProbabilityTable:
    total = sum(counts.values())
    by_pc: dict[int, int] = {}
    by_value: list[dict[int, int]] = [{} for _ in range(n_registers)]
    for config, count in counts.items():
        by_pc[config.pc] = by_pc.get(config.pc, 0) + count
        for tally, value in zip(by_value, config.registers, strict=True):
            capped = min(value, max_value)
            tally[capped] = tally.get(capped, 0) + count
    tails = []
    for tally in by_value:
        tail = []
        at_least = 0
        for k in range(max_value, 0, -1):
            at_least += tally.get(k, 0)
            tail.append(Fraction(at_least, total))
        tails.append(tuple(reversed(tail)))
    return ProbabilityTable(
        depth=depth,
        pc_probs=tuple(Fraction(by_pc.get(i, 0), total) for i in range(1, max(by_pc) + 1)),
        register_tails=tuple(tails),
    )


def path_frontiers(
    machine: Machine, initial: Config | Iterable[Config]
) -> Iterator[dict[Config, int]]:
    """How many paths of each length end in each configuration.

    Yields, for lengths 0, 1, 2, and so on, a mapping from configuration to
    the number of distinct rule sequences of exactly that length that arrive
    there. This is the WFR ``Evolve`` frontier with equal entries counted
    instead of repeated, so it reaches depths where the list itself would not
    fit in memory. Ends when no path can continue.
    """
    starts = [initial] if isinstance(initial, Config) else list(initial)
    counts: dict[Config, int] = {}
    for config in starts:
        counts[config] = counts.get(config, 0) + 1
    while counts:
        yield counts
        following: dict[Config, int] = {}
        for config, count in counts.items():
            for _, successor in machine.step(config):
                following[successor] = following.get(successor, 0) + count
        counts = following


def probability_profile(
    machine: Machine,
    initial: Config | Iterable[Config],
    depth: int,
    max_value: int = 10,
) -> list[ProbabilityTable]:
    """The WFR ``MRMProbPlot`` data: one `ProbabilityTable` per depth.

    Covers depths 0 to ``depth``, or fewer if every path has ended by then.
    Entry ``t`` equals ``probability_table(tree_evolution, t, max_value)``.
    """
    if depth < 0:
        raise ValueError(f"depth must be non-negative, got {depth}")
    tables = []
    for t, counts in enumerate(path_frontiers(machine, initial)):
        if t > depth:
            break
        tables.append(table_from_counts(t, counts, machine.n_registers, max_value))
    return tables


@dataclass(frozen=True)
class ReconvergenceReport:
    """How often multiway branch pairs merge back together.

    ``pairs`` counts ordered-by-position unordered pairs of distinct
    successors over all branching nodes; ``merged`` counts those with a
    common descendant within the window. ``unmerged`` lists up to ten
    ``(node, a, b)`` witnesses that failed to merge.
    """

    within: int
    pairs: int
    merged: int
    unmerged: tuple[tuple[NodeId, NodeId, NodeId], ...]

    @property
    def fraction(self) -> Fraction | None:
        return Fraction(self.merged, self.pairs) if self.pairs else None


def reconvergence(ev: Evolution, within: int = 8) -> ReconvergenceReport:
    """Check every branch pair in a states-mode evolution for reconvergence.

    Two branches reconverge when the successors have a common descendant
    within ``within`` further steps. Branch pairs at the exploration edge of
    a truncated evolution may be reported as unmerged simply because their
    joint future was cut off; rerun with larger caps to resolve those.
    """
    succ = successor_lists(ev)
    reach_cache: dict[NodeId, set[NodeId]] = {}

    def bounded_reach(start: NodeId) -> set[NodeId]:
        cached = reach_cache.get(start)
        if cached is None:
            cached = {start}
            frontier = [start]
            for _ in range(within):
                nxt = [w for v in frontier for w in succ[v] if w not in cached]
                if not nxt:
                    break
                cached.update(nxt)
                frontier = nxt
            reach_cache[start] = cached
        return cached

    pairs = 0
    merged = 0
    unmerged: list[tuple[NodeId, NodeId, NodeId]] = []
    for node in ev.nodes:
        branches: list[NodeId] = []
        for w in succ[node]:
            if w not in branches:
                branches.append(w)
        for i, a in enumerate(branches):
            for b in branches[i + 1 :]:
                pairs += 1
                if bounded_reach(a) & bounded_reach(b):
                    merged += 1
                elif len(unmerged) < 10:
                    unmerged.append((node, a, b))
    return ReconvergenceReport(within=within, pairs=pairs, merged=merged, unmerged=tuple(unmerged))


@dataclass(frozen=True)
class AbsorptionTimeDistribution:
    """The distribution of the halting time under the uniform branching measure.

    ``probabilities[t]`` is the probability of reaching a halt or stuck state
    at exactly step ``t``. ``tail`` is the mass not absorbed within the
    horizon: mass still in flight, trapped in cycles, or stalled at states a
    cap cut off. When every trajectory halts within the horizon, the mean of
    the distribution equals `AbsorptionResult.expected_steps`.
    """

    probabilities: tuple[Fraction, ...]
    tail: Fraction
    horizon: int

    def mean_within_horizon(self) -> Fraction:
        return sum((t * p for t, p in enumerate(self.probabilities)), Fraction(0))


def absorption_time_distribution(
    ev: Evolution, horizon: int = 200, *, exact: bool = True
) -> AbsorptionTimeDistribution:
    """Propagate the uniform-branching mass forward and record absorptions.

    With ``exact`` (the default) all arithmetic is rational. ``exact=False``
    computes in floats, which is what the web explorer asks for: on cyclic
    graphs exact denominators grow like ``outdeg ** t``, and floats keep long
    horizons cheap. Float results are wrapped back into fractions verbatim.
    """
    succ = successor_lists(ev)
    missing = ev.missing_branches()
    outdeg = {n: len(succ[n]) + missing.get(n, 0) for n in ev.nodes}
    absorbing = {n for n, kind in ev.terminals.items() if kind is not TerminalKind.CUTOFF}
    roots = ev.layers[0] if ev.layers else []
    mass: dict[NodeId, Fraction | float]
    if exact:
        mass = dict.fromkeys(roots, Fraction(1, max(len(roots), 1)))
        zero: Fraction | float = Fraction(0)
    else:
        mass = dict.fromkeys(roots, 1.0 / max(len(roots), 1))
        zero = 0.0

    probabilities: list[Fraction | float] = []
    stalled = zero
    for _ in range(horizon + 1):
        absorbed = zero
        moving: dict[NodeId, Fraction | float] = {}
        for node, amount in mass.items():
            if node in absorbing:
                absorbed = absorbed + amount
            elif outdeg[node] == 0:
                stalled = stalled + amount  # cut off by a cap: fate unknown
            else:
                moving[node] = amount
        probabilities.append(absorbed)
        if not moving:
            mass = {}
            break
        nxt: dict[NodeId, Fraction | float] = {}
        for node, amount in moving.items():
            share = amount / outdeg[node]
            for target in succ[node]:
                nxt[target] = nxt.get(target, zero) + share
            if node in missing:
                stalled = stalled + share * missing[node]
        mass = nxt
    in_flight = sum(mass.values(), zero)
    tail = stalled + in_flight
    return AbsorptionTimeDistribution(
        probabilities=tuple(Fraction(p) for p in probabilities),
        tail=Fraction(tail),
        horizon=horizon,
    )
