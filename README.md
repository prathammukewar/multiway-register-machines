# Multiway register machines

[![CI](https://github.com/prathammukewar/multiway-register-machines/actions/workflows/ci.yml/badge.svg)](https://github.com/prathammukewar/multiway-register-machines/actions/workflows/ci.yml)

A register machine keeps a few counters and follows a short program: add one
here, take one there, go to line 3. Give it two lines to go to and it takes
both. It no longer has a next state, it has a graph of them.

This package draws that graph, counts the paths through it exactly, and works
out the odds that a random run ever stops. It is plain Python with no
dependencies, and [the same code runs in your browser](https://prathammukewar.github.io/multiway-register-machines/)
with nothing to install.

![A graph of twenty states growing step by step, two arrows leaving each one](https://raw.githubusercontent.com/prathammukewar/multiway-register-machines/main/docs/figures/fibonacci-reveal.svg)

It started as the code for my Wolfram Summer Research Program article,
["State Evolution in Multiway Register Machines Featuring Applications to
Recursive Functions"](https://community.wolfram.com/groups/-/m/t/3499350),
and it reproduces the Wolfram Function Repository resource
[MultiwayRegisterMachine](https://resources.wolframcloud.com/FunctionRepository/resources/MultiwayRegisterMachine/)
without Mathematica.

## Three machines to open first

<table>
<tr>
<td width="33%" valign="top"><a href="https://prathammukewar.github.io/multiway-register-machines/fibonacci/"><img src="https://raw.githubusercontent.com/prathammukewar/multiway-register-machines/main/docs/figures/fibonacci-dag.svg" alt="States of the Fibonacci machine"></a></td>
<td width="33%" valign="top"><a href="https://prathammukewar.github.io/multiway-register-machines/grid_paths/"><img src="https://raw.githubusercontent.com/prathammukewar/multiway-register-machines/main/docs/figures/grid-paths.svg" alt="States of the grid machine"></a></td>
<td width="33%" valign="top"><a href="https://prathammukewar.github.io/multiway-register-machines/simple/"><img src="https://raw.githubusercontent.com/prathammukewar/multiway-register-machines/main/docs/figures/probability-plot.svg" alt="Probability plot of the article's simple machine"></a></td>
</tr>
<tr>
<td valign="top"><a href="https://prathammukewar.github.io/multiway-register-machines/fibonacci/">Fibonacci recursion</a>. From k, go to k − 1 and to k − 2. Starting at 20 there are 6,765 paths, and they all fit through 20 states.</td>
<td valign="top"><a href="https://prathammukewar.github.io/multiway-register-machines/grid_paths/">Grid paths</a>. One step right or one step up at a time. There are C(6, 3) = 20 ways to cross a 3 by 3 grid.</td>
<td valign="top"><a href="https://prathammukewar.github.io/multiway-register-machines/simple/">The article's simple machine</a>, as its probability plot. The number of paths follows a(n) = a(n − 3) + a(n − 4), which is <a href="https://oeis.org/A079398">A079398</a>.</td>
</tr>
</table>

Every machine in the article has a page too
([here they are, figure by figure](https://github.com/prathammukewar/multiway-register-machines/blob/main/docs/article-figures.md)),
including the
[halting](https://prathammukewar.github.io/multiway-register-machines/halting/) and
[non-halting](https://prathammukewar.github.io/multiway-register-machines/non_halting/) pair,
the [polynomial](https://prathammukewar.github.io/multiway-register-machines/polynomial/),
and [Collatz](https://prathammukewar.github.io/multiway-register-machines/collatz/).

## Install

```bash
pip install git+https://github.com/prathammukewar/multiway-register-machines
```

It needs Python 3.10 or newer. The import name is `mrm`.

```python
from mrm import absorption, evolve, load_preset, terminal_path_counts

doc = load_preset("grid_paths")
ev = evolve(doc.machine, doc.initial)
terminal_path_counts(ev)          # {16: 20}
absorption(ev).expected_steps     # Fraction(6, 1)
```

In a notebook, `ev` on its own line draws the graph.

A machine of your own is a list of instructions, in the same format the
Wolfram function takes. Each one names a register, 0 to add or 1 to take away,
the lines to go to next, and for a subtraction the lines to go to when the
register is empty:

```python
from mrm import Config, evolve, machine_from_wfr

machine = machine_from_wfr([[1, 0, [2]], [2, 0, [3, 4]], [1, 0, [4]], [1, 1, [1], []]])
evolve(machine, Config(1, (0, 0)), max_steps=24)
# <Evolution mode=states nodes=125 edges=144 steps=24, truncated by max_steps>
```

## On the command line

```bash
mrm list                                # the machines that ship with it
mrm run fibonacci --start "1|30"        # 832,040 paths through 30 states
mrm run halting --analyze               # 93.8% of random runs have stopped by then
mrm path collatz_forward --to "8|0,1"   # the shortest way to a state
mrm link my_machine.json                # a link that opens it in the explorer
mrm figure all --out figures            # every figure in docs/, byte for byte
mrm verify                              # check the engine against closed forms
```

## What it works out

Path counts are exact however large they get. If a loop makes a count
infinite, the answer says so and `cycle_witness` shows you the loop.

Treat every choice as an even draw and a machine becomes a Markov chain.
`absorption` solves it in fractions: the odds of stopping in each state, the
odds of looping forever, and the average number of steps. When a run is cut
short by a limit, the summary says only what the drawn part settles, such as
the share that has stopped within 20 steps.

`probability_profile` is the article's probability plot, which shows where the
paths are after each step. The Wolfram version lists every path, and a machine
that doubles has over a million of them after 20 steps. This one carries a
count for each configuration instead, so 200 steps take a moment.

The article scores a program's complexity from its instructions alone. The
summary sets the measured growth of the path count beside it. For the halting
and non-halting machines, which both score 1.4142, each step really
multiplies the paths by about 1.18 and 1.43.

`path_at` gives any path by number, `branchial_graph` joins states that split
from the same parent, and `causal_analysis` tells apart the two reasons that
branches merge again. In the grid the steps can be done in either order. In
the Fibonacci machine they cannot, and paths meet only because they arrive at
the same number.

## How far to trust it

The engine was ported from the published source of the Wolfram function, and
golden tests hold it to the outputs recorded in that function's notebook and
in the article's: lists of states to depth 15, graphs with the same numbering
and edge order, and the complexity values to full precision.
[ASSUMPTIONS.md](https://github.com/prathammukewar/multiway-register-machines/blob/main/ASSUMPTIONS.md)
lists every place where the original left something open, and
[docs/porting-notes.md](https://github.com/prathammukewar/multiway-register-machines/blob/main/docs/porting-notes.md)
pairs each Wolfram function with its Python one. The model itself is written
out in [docs/semantics.md](https://github.com/prathammukewar/multiway-register-machines/blob/main/docs/semantics.md).

`mrm verify` compares the engine with formulas it knows nothing about:
binomials for the grid, Fibonacci numbers for the recursion, and the Collatz
rule in ordinary arithmetic. The tests also check the exact solver against a
slow, plain one on hundreds of random machines.

## The explorer

The page has no build system to speak of and does no mathematics of its own. A
web worker loads Python through Pyodide and installs this package, so a number
on the page is the number `mrm` gives you. The presets draw at once from runs
stored when the site was built, and the live engine takes over when it has
loaded.

An untouched machine has a short address. Anything you change is written into
the link, so sending someone the address sends them exactly what you see.

To put a live graph in a page of your own, press Copy embed code, or write it
yourself:

```html
<iframe src="https://prathammukewar.github.io/multiway-register-machines/fibonacci/?embed"
        width="100%" height="520" loading="lazy" title="Fibonacci recursion"></iframe>
```

To work on the site, run `npm install && npm run build` in `web/`, build a
wheel with `python -m build --wheel`, then run `python scripts/build_site.py`
and serve `web/dist`. The browser tests in `web/e2e` run on every push.

The site also has [five exercises](https://prathammukewar.github.io/multiway-register-machines/exercises/)
for a class on nondeterminism, with answers that open as machines.

## Citing

GitHub's "Cite this repository" button covers the software. For the ideas,
please cite the article:

```bibtex
@misc{mukewar2025multiway,
  author       = {Mukewar, Pratham},
  title        = {State Evolution in Multiway Register Machines Featuring
                  Applications to Recursive Functions},
  year         = {2025},
  howpublished = {Wolfram Community, Wolfram Summer Research Program},
  url          = {https://community.wolfram.com/groups/-/m/t/3499350}
}
```

MIT license.
