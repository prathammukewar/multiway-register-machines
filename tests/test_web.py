"""The JSON glue the explorer page and the site build share."""

import json

from mrm.presets import available_presets, load_preset
from mrm.serialize import machine_to_json
from mrm.web import DEFAULT_PARAMS, branchial, json_text, random_machine, run, wolfram_text
from mrm.weblink import app_state


def _run_preset(name, **overrides):
    doc_text = json.dumps(machine_to_json(load_preset(name)))
    return run(doc_text, json.dumps({**DEFAULT_PARAMS, **overrides}))


def test_default_params_match_the_permalink_defaults():
    assert app_state(load_preset("simple"))["params"] == DEFAULT_PARAMS


def test_every_preset_runs_and_serializes():
    for name in available_presets():
        payload, ev = _run_preset(name)
        assert payload["ok"], name
        assert ev is not None
        assert len(payload["layout"]) == len(payload["evolution"]["nodes"])
        json.dumps(payload)


def test_runs_are_reproducible():
    first, _ = _run_preset("collatz")
    second, _ = _run_preset("collatz")
    assert json.dumps(first, sort_keys=True) == json.dumps(second, sort_keys=True)


def test_grid_paths_payload_carries_the_exact_analysis():
    payload, _ = _run_preset("grid_paths")
    assert payload["evolution"]["path_counts"] == {"16": "20"}
    assert payload["headline"]["lead"] == "20 paths"
    assert payload["odds"] == [{"label": "stops", "share": "100%", "exact": "1"}]
    assert payload["expected_steps"] == {"value": "6", "exact": "6"}
    assert payload["stopping_times"] == [0, 0, 0, 0, 0, 0, 1]
    assert payload["routes"][-1] == "20 paths"


def test_counts_past_2_to_the_53_arrive_as_text():
    # JSON numbers this large lose digits in a browser.
    payload, ev = _run_preset("complete_graph", max_steps=60)
    exact = json.loads(json_text(ev)["text"])["path_counts"]
    assert max(exact.values()) == 384307168202282326 > 2**53
    assert all(isinstance(count, str) for count in payload["paths"].values())
    assert all(isinstance(count, str) for count in payload["evolution"]["path_counts"].values())
    assert payload["headline"]["lead"] == "1.2 × 10¹⁸ paths"


def test_instruction_machines_get_diagrams_and_complexity():
    payload, _ = _run_preset("simple")
    assert payload["complexity"] == "1.1892"
    assert payload["rule_plot"].startswith("<svg")
    assert payload["circle_plot"].startswith("<svg")
    rules_only, _ = _run_preset("grid_paths")
    assert "rule_plot" not in rules_only


def test_edited_rules_lose_the_diagrams_of_the_old_program():
    doc = machine_to_json(load_preset("simple"))
    doc["rules"][0]["pc_to"] = 4
    payload, _ = run(json.dumps(doc), json.dumps(DEFAULT_PARAMS))
    assert payload["ok"]
    assert "complexity" not in payload and "rule_plot" not in payload


def test_profile_rows_match_the_steps_on_screen():
    payload, ev = _run_preset("simple", max_steps=6)
    rows = payload["profile"]["rows"]
    assert len(rows) == len(ev.layers) == 7
    # The article prints this row: {0.25, 0, 0.25, 0.5}, then the register tails.
    assert rows[6] == [[0.25, 0, 0.25, 0.5], [[0.75, 0.75], [1, 1]]]
    assert payload["profile"]["clipped_at"] is None


def test_sample_paths_run_from_the_start_to_an_end():
    payload, ev = _run_preset("fibonacci")
    samples = payload["samples"]
    assert samples["of"] == "6,765"
    assert len({tuple(p["edges"]) for p in samples["paths"]}) == len(samples["paths"]) == 24
    for path in samples["paths"]:
        assert ev.edges[path["edges"][0]].src == 1
        assert ev.edges[path["edges"][-1]].dst in ev.terminals
    looping, ev = _run_preset("collatz")
    assert looping["samples"]["of"] is None
    assert all(len(p["edges"]) <= len(ev.layers) - 1 for p in looping["samples"]["paths"])


def test_random_machines_are_lively_and_repeatable():
    found = random_machine(1234)
    assert found == random_machine(1234) == random_machine(found["seed"])
    params = {**DEFAULT_PARAMS, "max_steps": found["max_steps"]}
    payload, ev = run(json.dumps(found["document"]), json.dumps(params))
    assert payload["ok"] and len(ev.nodes) > 12
    assert str(found["seed"]) in found["document"]["name"]


def test_analysis_can_be_switched_off():
    payload, _ = _run_preset("grid_paths", analyze=False)
    assert "odds" not in payload and "stopping_times" not in payload


def test_bad_documents_report_problems_instead_of_raising():
    payload, ev = run("{}", json.dumps(DEFAULT_PARAMS))
    assert ev is None
    assert payload["ok"] is False
    assert payload["problems"]


def test_missing_initial_configuration_is_a_problem():
    doc = machine_to_json(load_preset("grid_paths"))
    doc.pop("initial", None)
    payload, ev = run(json.dumps(doc), json.dumps(DEFAULT_PARAMS))
    assert ev is None
    assert payload["problems"] == ["no initial configuration set"]


def test_branchial_and_wolfram_text():
    _, ev = _run_preset("grid_paths")
    ties = branchial(ev, 1)
    assert ties["ok"] and ties["edges"] == [[2, 3]]
    assert branchial(ev, 999) == {"ok": True, "edges": []}
    assert branchial(None, 1) == {"ok": False, "edges": []}
    text = wolfram_text(ev)
    assert text["ok"] and text["text"].startswith('<|"Nodes"')
    assert wolfram_text(None) == json_text(None) == {"ok": False, "text": ""}
