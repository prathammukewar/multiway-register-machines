"""Figures are well-formed, repeatable, and show what they claim to."""

import re
from xml.etree import ElementTree

import pytest

from mrm import Condition, Config, Machine, Rule, Update, evolve, load_preset, probability_profile
from mrm.builders import SIMPLE_MRM, fibonacci_machine, grid_paths_machine
from mrm.figures import (
    FIGURES,
    INK,
    evolution_svg,
    make_figure,
    probability_plot_svg,
    share_card_svg,
)
from mrm.machine import machine_from_wfr

SVG = "{http://www.w3.org/2000/svg}"


def count(svg: str, tag: str) -> int:
    return len(ElementTree.fromstring(svg).findall(f".//{SVG}{tag}"))


@pytest.mark.parametrize("name", list(FIGURES))
def test_figures_are_well_formed_and_repeatable(name):
    for content in FIGURES[name]().values():
        ElementTree.fromstring(content)
    assert FIGURES[name]() == FIGURES[name]()


def test_committed_figures_are_current(tmp_path):
    from pathlib import Path

    committed = Path(__file__).parent.parent / "docs" / "figures"
    for path in make_figure("all", tmp_path):
        assert path.read_text() == (committed / path.name).read_text(), path.name


def test_every_arrow_has_a_head_and_every_state_a_label():
    ev = evolve(grid_paths_machine(3, 3), Config(1, (0, 0)))
    svg = evolution_svg(ev)
    assert count(svg, "path") == 2 * len(ev.edges) + 1  # curve and head, plus one marker
    labels = [t.text for t in ElementTree.fromstring(svg).findall(f".//{SVG}text")]
    assert "0, 0" in labels and "3, 3" in labels


def test_path_ends_are_solid_and_cut_off_states_dashed():
    done = evolution_svg(evolve(fibonacci_machine(), Config(1, (6,))))
    assert done.count(f'fill="{INK}" stroke="{INK}"') == 2  # k = 1 and k = 2
    cut = evolution_svg(evolve(fibonacci_machine(), Config(1, (9,)), max_steps=2))
    assert cut.count("stroke-dasharray") == 2 and f'fill="{INK}" stroke="{INK}"' not in cut


def test_upto_draws_only_the_first_steps():
    ev = evolve(fibonacci_machine(), Config(1, (12,)))
    part = evolution_svg(ev, upto=2)
    drawn = sum(len(layer) for layer in ev.layers[:3])
    assert part.count('rx="6"') == drawn < len(ev.nodes)


def test_odd_names_do_not_break_the_file():
    machine = Machine(
        1, (Rule("a<b & \"c\"", 1, (Condition(1, "<", 2),), (Update(1, 1),), 1),)
    )  # fmt: skip
    ev = evolve(machine, Config(1, (0,)))
    svg = evolution_svg(ev, caption='x < y & "z"', node_text=lambda n: f"<{n}>")
    root = ElementTree.fromstring(svg)
    assert root.get("aria-label") == 'x < y & "z"'


def test_probability_plot_has_a_row_per_step():
    tables = probability_profile(machine_from_wfr(SIMPLE_MRM, 2), Config(1, (0, 0)), 25)
    svg = probability_plot_svg(tables)
    dots = sum(1 for table in tables for share in table.pc_probs if share)
    assert count(svg, "circle") == dots
    assert len(tables) == 26


@pytest.mark.parametrize("view", ["graph", "registers"])
@pytest.mark.parametrize("name", ["fibonacci", "polynomial", "non_halting"])
def test_share_cards_are_1200_by_630(name, view):
    doc = load_preset(name)
    ev = evolve(doc.machine, doc.initial, max_steps=20)
    tables = probability_profile(doc.machine, doc.initial, 20)
    svg = share_card_svg(
        ev, tables, name=doc.name, lead="1,278 paths", tail="after 20 steps", link="x", view=view
    )
    root = ElementTree.fromstring(svg)
    assert (root.get("width"), root.get("height")) == ("1200", "630")
    placed = re.search(r"translate\(([-\d.]+) ([-\d.]+)\) scale\(([\d.]+)\)", svg)
    assert placed and float(placed[3]) > 0.25
