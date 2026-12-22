"""Deterministic layered layout for evolution graphs.

A tree gets the classic drawing in which leaves take successive columns and
every parent sits centered over its children, so no two branches cross.

Merged graphs are drawn Sugiyama-style: nodes are ranked by their BFS layer,
ordered within each rank by a fixed number of median-heuristic sweeps, and
placed on a grid with each rank centered. There is no randomness and no force
simulation; the same evolution always yields byte-identical coordinates, which
is what lets the published figures and the web explorer agree.
"""

from __future__ import annotations

from statistics import median

from .evolve import Evolution, NodeId

PASSES = 4


def layered_layout(
    ev: Evolution, *, x_gap: float = 1.0, y_gap: float = 1.0
) -> dict[NodeId, tuple[float, float]]:
    """Coordinates for every node, with its layer as the row."""
    if ev.mode == "tree":
        return _tree_layout(ev, x_gap, y_gap)
    rank: dict[NodeId, int] = {}
    for r, layer in enumerate(ev.layers):
        for node in layer:
            rank[node] = r
    orders: list[list[NodeId]] = [list(layer) for layer in ev.layers]

    parents: dict[NodeId, list[NodeId]] = {n: [] for n in ev.nodes}
    children: dict[NodeId, list[NodeId]] = {n: [] for n in ev.nodes}
    for edge in ev.edges:
        if rank[edge.dst] == rank[edge.src] + 1:
            parents[edge.dst].append(edge.src)
            children[edge.src].append(edge.dst)

    def sweep(target: list[NodeId], reference: list[NodeId], up: bool) -> list[NodeId]:
        position = {n: i for i, n in enumerate(reference)}
        current = {n: i for i, n in enumerate(target)}

        def key(node: NodeId) -> float:
            neighbors = parents[node] if up else children[node]
            spots = [position[p] for p in neighbors if p in position]
            return median(spots) if spots else float(current[node])

        return sorted(target, key=key)  # stable: ties keep current order

    for _ in range(PASSES):
        for r in range(1, len(orders)):
            orders[r] = sweep(orders[r], orders[r - 1], up=True)
        for r in range(len(orders) - 2, -1, -1):
            orders[r] = sweep(orders[r], orders[r + 1], up=False)

    positions: dict[NodeId, tuple[float, float]] = {}
    for r, row in enumerate(orders):
        offset = (len(row) - 1) / 2
        for i, node in enumerate(row):
            positions[node] = ((i - offset) * x_gap, r * y_gap)
    return positions


def _tree_layout(ev: Evolution, x_gap: float, y_gap: float) -> dict[NodeId, tuple[float, float]]:
    children: dict[NodeId, list[NodeId]] = {n: [] for n in ev.nodes}
    for edge in ev.edges:
        children[edge.src].append(edge.dst)
    column: dict[NodeId, float] = {}
    leaves = 0
    stack = [(root, False) for root in reversed(ev.layers[0] if ev.layers else [])]
    while stack:
        node, returning = stack.pop()
        below = children[node]
        if returning:
            column[node] = (column[below[0]] + column[below[-1]]) / 2
        elif below:
            stack.append((node, True))
            stack.extend((child, False) for child in reversed(below))
        else:
            column[node] = float(leaves)
            leaves += 1
    middle = (leaves - 1) / 2
    return {
        node: ((column[node] - middle) * x_gap, row * y_gap)
        for row, layer in enumerate(ev.layers)
        for node in layer
    }
