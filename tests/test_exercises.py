"""The exercises page prints only numbers the engine agrees with."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

from exercises import COIN, EXERCISES, SUBSET, TRIBONACCI, exercises_page

from mrm import Config, evolve, load_preset, terminal_path_counts
from mrm.presets import BY_ID
from mrm.serialize import machine_to_json
from mrm.web import DEFAULT_PARAMS, run


def payload(document, steps=60):
    params = json.dumps({**DEFAULT_PARAMS, "max_steps": steps})
    result, ev = run(json.dumps(machine_to_json(document)), params)
    assert result["ok"]
    return result, ev


@pytest.mark.parametrize("exercise", EXERCISES, ids=lambda e: e.title)
def test_answers_open_on_the_promised_result(exercise):
    assert exercise.start in BY_ID
    if exercise.sentence:
        result, _ = payload(exercise.solution, exercise.max_steps)
        head = result["headline"]
        assert f"{head['lead']} {head['tail']}" == exercise.sentence


def test_three_choices_add_the_three_counts_before():
    counts = [
        sum(terminal_path_counts(evolve(TRIBONACCI, Config(1, (k,)))).values())
        for k in range(1, 11)
    ]
    assert counts == [1, 1, 1, 3, 5, 9, 17, 31, 57, 105]


def test_the_coin_has_endless_paths_and_always_stops():
    result, ev = payload(next(e.solution for e in EXERCISES if e.solution.machine is COIN))
    assert set(result["paths"].values()) == {"endless"}
    assert result["odds"] == [{"label": "stops", "share": "100%", "exact": "1"}]
    assert result["expected_steps"]["value"] == "2"
    assert not ev.truncated


def test_two_guesses_make_eight():
    ev = evolve(SUBSET, Config(1, (0,)))
    ends = {ev.nodes[n].pc: 0 for n in ev.terminals}
    for node, count in terminal_path_counts(ev).items():
        ends[ev.nodes[node].pc] += count
    assert ends == {5: 2, 4: 6}


def test_growth_figures():
    for name, growth in (("halting", 1.18), ("non_halting", 1.43)):
        result, _ = payload(load_preset(name), BY_ID[name].max_steps)
        assert round(float(result["growth"]), 2) == growth
        assert result["complexity"] == "1.4142"


def test_page_is_complete():
    page = exercises_page("{{EXERCISES}}", "https://example.org/")
    assert page.count("<section>") == len(EXERCISES) and "\u2014" not in page
