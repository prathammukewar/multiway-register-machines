"""The catalog promises things about each machine. Every number is checked here."""

import json
import re

import pytest

from mrm import Config, load_preset
from mrm.presets import BY_ID, CATALOG, GROUPS, available_presets
from mrm.serialize import machine_to_json
from mrm.web import DEFAULT_PARAMS, run


def outcome(name, *, registers=None, steps=None, guards=None, mode="states"):
    """Headline and evolution of a preset, optionally from other settings."""
    doc = machine_to_json(load_preset(name))
    if registers is not None:
        doc["initial"][1] = registers
    if guards is not None:
        for rule in doc["rules"]:
            rule["guard"][0]["value"] = guards
    params = {**DEFAULT_PARAMS, "mode": mode, "max_steps": steps or BY_ID[name].max_steps}
    payload, ev = run(json.dumps(doc), json.dumps(params))
    assert payload["ok"], payload
    assert "analysis_error" not in payload
    return payload["headline"], ev


def ending(name, registers):
    head, ev = outcome(name, registers=registers)
    assert not ev.truncated
    return ev.nodes[next(iter(ev.terminals))].registers, head


def test_catalog_and_files_agree():
    assert [entry.id for entry in CATALOG] == available_presets()
    assert {entry.group for entry in CATALOG} == set(GROUPS)
    for entry in CATALOG:
        doc = load_preset(entry.id)
        assert doc.name and doc.description and doc.initial and entry.try_next
        if entry.knob and entry.knob.register:
            value = doc.initial.registers[entry.knob.register - 1]
            assert entry.knob.low <= value <= entry.knob.high


def test_text_reads_like_a_person_wrote_it():
    for entry in CATALOG:
        doc = load_preset(entry.id)
        text = f"{doc.name} {doc.description} {entry.try_next}"
        assert "\u2014" not in text and "\u2013" not in text, entry.id
        assert "->" not in text and "!" not in text, entry.id
        assert not re.search(r"\s{2,}", text), entry.id


@pytest.mark.parametrize(
    ("name", "sentence"),
    [
        ("fibonacci", "6,765 paths through 20 states"),
        ("grid_paths", "20 paths through 16 states"),
        ("collatz", "40 paths after 40 steps, through 121 states"),
        ("collatz_reverse", "3 paths after 120 steps, through 216 states"),
        ("single_way", "One path still going after 20 steps"),
        ("simple", "129 paths after 24 steps, through 125 states"),
        ("complete_graph", "1,024 paths after 10 steps, through 30 states"),
        ("polynomial", "One path that stops after 253 steps"),
        ("collatz_forward", "One path into a loop of 34 states after 111 steps"),
        ("fibonacci_paper", "One path still going after 250 steps"),
    ],
)
def test_headlines(name, sentence):
    head, _ = outcome(name)
    assert f"{head['lead']} {head['tail']}" == sentence


@pytest.mark.parametrize("name", ["fibonacci", "grid_paths"])
def test_hooks_quote_the_real_numbers(name):
    head, ev = outcome(name)
    assert BY_ID[name].hook == f"{head['lead']}, {len(ev.nodes)} states"


class TestSuggestions:
    def test_fibonacci_at_30(self):
        head, ev = outcome("fibonacci", registers=[30])
        assert head["lead"] == "832,040 paths" and len(ev.nodes) == 30
        assert "30th Fibonacci number" in head["note"]

    def test_fibonacci_across_the_whole_knob(self):
        a, b = 1, 1
        for k in range(3, BY_ID["fibonacci"].knob.high + 1):
            a, b = b, a + b
            head, _ = outcome("fibonacci", registers=[k])
            assert head["lead"] == f"{b:,} paths"

    def test_grid_at_8(self):
        head, _ = outcome("grid_paths", guards=8)
        assert head["lead"] == "12,870 paths" and "C(16, 8)" in head["note"]

    def test_collatz_reverse_at_200_adds_four_numbers(self):
        before, _ = outcome("collatz_reverse")
        after, _ = outcome("collatz_reverse", steps=200)
        numbers = [set(re.findall(r"\d+", h["note"].split(":")[1])) for h in (before, after)]
        assert numbers[1] - numbers[0] == {"20", "12", "24", "40"}

    def test_halting_and_non_halting_compare_as_quoted(self):
        halting, _ = outcome("halting")
        other, _ = outcome("non_halting")
        assert halting["lead"] == "26 paths" and other["lead"] == "1,278 paths"
        for name in ("halting", "non_halting"):
            payload, _ = run(
                json.dumps(machine_to_json(load_preset(name))), json.dumps(DEFAULT_PARAMS)
            )
            assert payload["complexity"] == "1.4142"
        rules = [load_preset(n).machine.rules for n in ("halting", "non_halting")]
        assert {r for r in set(rules[0]) ^ set(rules[1])} == {
            r for machine in rules for r in machine if r.pc_from == 6
        }

    def test_simple_grows_a_little_faster_than_its_complexity(self):
        doc = json.dumps(machine_to_json(load_preset("simple")))
        payload, _ = run(doc, json.dumps({**DEFAULT_PARAMS, "max_steps": 24}))
        assert (
            payload["complexity"][:4] == "1.18" and round(float(payload["complexity"]), 2) == 1.19
        )
        assert round(float(payload["growth"]), 2) == 1.22
        # OEIS A079398: a(n) = a(n - 3) + a(n - 4), as the headline's note says.
        counts = [int(term) for term in payload["path_sequence"]]
        assert counts[:9] == [1, 1, 2, 2, 2, 3, 4, 4, 5]
        assert all(counts[n] == counts[n - 3] + counts[n - 4] for n in range(4, len(counts)))

    def test_complete_graph_settles_at_a_third_each(self):
        payload, _ = run(
            json.dumps(machine_to_json(load_preset("complete_graph"))), json.dumps(DEFAULT_PARAMS)
        )
        rows = payload["profile"]["rows"]
        assert rows[0][0] == [1] and rows[1][0] != rows[2][0]
        assert rows[-1][0] == [0.333, 0.333, 0.333]

    def test_paper_fibonacci_at_600(self):
        before, _ = outcome("fibonacci_paper")
        after, _ = outcome("fibonacci_paper", steps=600)
        assert "1, 1, 2, 3, 5, 8 at" in before["note"]
        assert "1, 1, 2, 3, 5, 8, 13, 21 at" in after["note"]

    def test_parity_collatz_from_6(self):
        head, ev = outcome("collatz_forward", registers=[0, 6])
        assert "6, 3, 10, 5, 16, 8, 4, 2, 1." in head["note"] and not ev.truncated

    def test_arithmetic_machines_over_their_whole_knobs(self):
        for x in range(13):
            assert ending("multiply_by_4", [x, 0])[0] == (0, 4 * x)
            assert ending("add", [x, 4])[0] == (0, x + 4)
        for x in range(21):
            assert ending("divide_by_4", [x, 0])[0] == (0, x // 4 + 1)
        for x in range(6):
            assert ending("subtract", [x, 5])[0] == (0, 5 - x)
        for x in range(9):
            assert ending("multiply", [x, 4, 0, 0])[0] == (0, 4, 0, 4 * x)
        for y in range(4):
            assert ending("power", [2, 2, 0, 0, y])[0][0] == 2 * 2**y
            registers, head = ending("polynomial", [2, 2, 0, 0, y])
            assert registers[0] == 2 * 2**y + 2
            assert head["note"].startswith(f"Register 1 ends at {2 * 2**y + 2}, which is")

    def test_custom_with_an_idle_loop_never_runs_out_of_paths(self):
        doc = machine_to_json(load_preset("custom"))
        doc["rules"].append({"id": "idle", "pc_from": 1, "guard": [], "updates": [], "pc_to": 1})
        payload, _ = run(json.dumps(doc), json.dumps(DEFAULT_PARAMS))
        assert set(payload["paths"].values()) == {"endless"}
        assert {row["label"] for row in payload["odds"]} == {"stops", "loops forever"}


def test_starting_configurations_match_the_paper():
    assert load_preset("collatz_forward").initial == Config(8, (0, 5))
    assert load_preset("polynomial").initial == Config(1, (2, 2, 0, 0, 3))
    assert load_preset("fibonacci_paper").initial == Config(1, (1, 1, 0, 0))
