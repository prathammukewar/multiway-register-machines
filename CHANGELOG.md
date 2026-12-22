# Changelog

## 0.1.0

First public release.

- The engine evolves multiway register machines as a tree of paths or a graph
  of merged states, with limits on steps, states and states per step. It is
  ported from the Wolfram Function Repository resource
  `MultiwayRegisterMachine` and held to its recorded outputs by golden tests.
- Path counts are exact at any size, and complete paths can be fetched by
  number. A count that a loop makes infinite says so and names the loop.
- Stopping odds, average steps and stopping times come out as exact fractions.
  For a run cut short by a limit the summary states only the share that stops
  within the steps drawn.
- `probability_profile` and `probability_plot_svg` reproduce the article's
  probability plot at any depth. Rule and circle diagrams are ported as well.
- Branchial graphs, reconvergence, data dependencies along a path, and a study
  of random machines.
- Twenty machines ship as presets, among them every program in the article.
- Command line: `mrm list`, `run`, `path`, `link`, `export`, `figure`,
  `ensemble` and `verify`. `--start` replaces the starting configuration.
- The explorer runs the same package in the browser. Every machine has a page
  and a link preview of its own. States can be clicked, walked with the arrow
  keys, traced path by path, merged and split, and edited with undo. Results
  can be shared as a link, a picture or a live embed, and saved as SVG, PNG,
  JSON, Wolfram Language or a machine file.
- Five exercises with answers that open as machines, and a list of the
  article's figures with a live page for each.
