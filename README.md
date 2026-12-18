# MLIRViz

Visual tools for MLIR compiler developers. The first one is the pass timeline: step through an MLIR pass pipeline and see what each pass did to the IR. Runs in the browser (hostable as a static site) or as a VS Code extension.

![Stepping through the passes of a ResNet-50 dump, then the graph and before/after views](docs/img/tour.gif)

More pictures, one per feature, are in [Screenshots](#screenshots). All of them use synthetic test dumps.

## Run locally

Nothing to install or build: the browser version is plain HTML and JavaScript with no dependencies.

```sh
git clone <repo-url> mlirviz
cd mlirviz
```

Then either:

- **Open the file directly:** open `web/index.html` in Chrome, Edge, Firefox or Safari (double-click it, or `open web/index.html` on macOS, `xdg-open web/index.html` on Linux).
- **Or serve it over HTTP,** which is closer to the hosted setup:

  ```sh
  python3 -m http.server --directory web 8000
  ```

  and open <http://localhost:8000>. This simple server doesn't send the security headers from `deploy/nginx.conf`. To run with them, use the Docker image (see **Hosting**) and open <http://localhost:8080>.

Then drop a dump onto the page (see **Produce a dump** below).

To run the tests (Node 18 or newer; developed on Node 22; no `npm install` needed):

```sh
npm test
```

## 1. Produce a dump

```sh
mlir-opt input.mlir --pass-pipeline='...' \
  --mlir-print-ir-after-all --mlir-print-ir-module-scope --mlir-disable-threading \
  -o /dev/null 2> dump.mlir
```

- `--mlir-print-ir-module-scope` (needs `--mlir-disable-threading`) prints the whole module after every pass. **Recommended**: each diff is then exactly that pass's effect.
- Without it, MLIR prints only the op the pass ran on (e.g. one `func.func`). Each snapshot is then diffed against the previous snapshot *of the same op*. If a module-level pass changed a function in between, that change shows up in the next function-pass diff.
- Also without it, an op is known only by its name and `@symbol` (that is all the dump header gives). Two ops with the same name, e.g. `func.func @k` in two different `gpu.module`s, can't be told apart, so their snapshots get mixed up in diffs, pins and op counts. The dump can't show when this happens, so the app shows a warning above the pass list for any dump without module scope.
- Add `--mlir-print-debuginfo` to be able to follow one op through the passes (see below).
- Also add `--mlir-print-ir-before-all` to get a correct "before" for the first pass, and for function-scoped dumps.
- `--mlir-print-ir-after-change` / `--mlir-print-ir-after-failure` also work.

## 2a. In the browser

Open the hosted page (see **Hosting**), or `web/index.html` straight from disk, and drop the dump onto it. Click a pass, or use ↑/↓ or j/k, to see a side-by-side diff. Runs of unchanged lines are folded; click a fold to expand it.

- **Nothing is uploaded.** The file is read inside the browser; each user only ever sees what they opened.
- **Large dumps (GBs):** the file is indexed in one streaming pass (about 2.5 s for 1.1 GB in testing), then only the two snapshots being compared are read. Snapshots over 256 MB can only be shown with **Strip weights** on, because of browser string limits.
- **Ignore renumbering** (on by default) compares lines without value and `#map` numbering, so `%207` vs `%138` doesn't show as a change. Lines that match but now use a different value are marked yellow and counted as "rewired". It also applies to the pass list: a pass that only renumbered shows as "no change". Untick it for the plain text diff.
- **Op counts:** the chart above the pass list shows how many ops the IR has after each pass (click a bar to jump to that pass). The diff header lists which ops a pass added or removed, e.g. `linalg.generic −69`.
- **Find in all passes:** type text (or `/regex/`) in the box above the pass list and press Enter. It shows which passes contain it, tags the pass where it appears or is gone, and highlights it in the diff. Useful for "which pass removed this op?".
- **Compare two dumps:** open dump A, then **Compare with…** to pick dump B (e.g. the same pipeline from another compiler version). Passes are lined up by name; each is marked same, differs, or only in A/B, and the first difference is selected. Selecting a pass diffs A's IR (left) against B's (right) after that pass. **Close comparison** returns to A.
- **Graph view:** switch "Diff | Graph" above the diff to see the function after the pass as an op graph, with ops the pass added or rewired colored. It starts with a few ops around the first change; click an op (or a "+N" badge) to show more of its neighbours. Double-click an op with a region to open its body; "‹ Back" or Escape returns. Drag to pan, ctrl+wheel to zoom.
  The graph is read from the text, not by a full MLIR parser, so treat it as an approximation: it reads only each op's first line (operands on continuation lines of a hand-wrapped op are missed), and unusual custom syntax can confuse it. MLIR's own printer output, pretty or generic, works.
- **Before/after graphs:** the "Before/after" switch draws the function before the pass (left, removed ops in red) next to after (right, added ops in green). Click an op on either side to show its neighbours and its match on the other side. Ops the pass rewrote (their line changed) are linked by source location when the dump has `--mlir-print-debuginfo`, including several ops fused into one.
- **Colour rules:** in the graph views, **Rules…** takes one rule per line, e.g. `linalg.generic red`, `arith.* green`, `/dense<.*>/ yellow` (a regex on the op's line). The first matching rule colours the op; rules are kept in your browser.
- **Pin ops:** in the graph views, select an op and click **Pin**. Pinned ops stay on screen and are tracked from pass to pass; a bar shows whether each is unchanged, changed, gone or not created yet, and jumps to it.
- **Data overlay:** in the graph view, **Load data…** takes a CSV of `location,value` rows (e.g. profiler time per source line: `model.py:12:3,4.2` or `model.py:12,4.2`) or a JSON object, and colours each op by its value. Paths match exactly or, failing that, by file name alone (so `/home/me/proj/model.py` matches `model.py`). Needs a dump made with `--mlir-print-debuginfo`.
- **Follow one op:** for dumps made with `--mlir-print-debuginfo`, click an op's line number in the diff (for an op with regions, its first or closing line). Every pass is tagged with what happened to ops from that source location: created, turned into other ops, fused, or gone, and their lines are marked in the diff. You can also type `loc:"file.py":12:3` in the find box.
- **Strip weights** replaces `dense<…>` values over 64 characters with `dense_resource<stripped_HASH>` and drops `{-# dialect_resources #-}` blobs. Equal weights get equal hashes, so changed weights still show in the diff.

## Screenshots

**Pass timeline:** Each pass's diff, renumbering ignored; the chart shows ops after each pass.

![Pass timeline](docs/img/timeline.png)

**Find in all passes:** Which passes contain `linalg.matmul`, and where it is gone.

![Find in all passes](docs/img/find.png)

**Compare two dumps:** Passes lined up across two runs; the first difference is selected.

![Compare two dumps](docs/img/compare.png)

**Graph view:** The function after the pass, a few ops at a time; "+N" badges show what is hidden.

![Graph view](docs/img/graph.png)

In motion: select a changed op, reveal hidden inputs, open a region's body and go back, pin an op and follow it to the next pass, then Before/after.

![Graph view walkthrough](docs/img/graph-tour.gif)

**Before/after graphs:** Removed ops in red on the left; the selected op and its match on both sides.

![Before/after graphs](docs/img/before-after.png)

**Colour rules:** `linalg.generic blue`, `arith.* orange`, `tensor.pad magenta`, `tensor.empty green`, with counts in the legend.

![Colour rules](docs/img/rules.png)

**Pin ops:** Two pinned ops tracked into the next pass.

![Pin ops](docs/img/pins.png)

**Follow one op:** Clicking a line number follows that source location through every pass.

![Follow one op](docs/img/follow.png)

**Data overlay:** Ops coloured by a profiler CSV matched on source location.

![Data overlay](docs/img/overlay.png)

## 2b. In VS Code

1. Open `dump.mlir` in VS Code.
2. Command Palette → **MLIRViz: Open Pass Timeline from Active Editor**.
3. The **MLIRViz** panel (Explorer sidebar) lists the passes in order. Click one to open the before/after diff.
   - The filter icon hides passes that didn't change the IR.
   - Failed passes have an error icon. Hover a pass to see its full pass options.

Install the official **MLIR** extension (`llvm-vs-code-extensions.vscode-mlir`) too, to get syntax highlighting in the diffs.

## Hosting

The browser version is static files (`web/`): no backend, no database, nothing to configure. Serve that folder from any web server.

With Docker (nginx):

```sh
docker build -f deploy/Dockerfile -t mlirviz .
docker run -p 8080:8080 mlirviz
```

`deploy/nginx.conf` sends a Content-Security-Policy with `connect-src 'none'` and `form-action 'none'`: the browser refuses every network request from the page (fetch, XHR, WebSocket, beacons, form posts), so dumps cannot leave the user's machine even if the code were changed. If you use another server, copy those headers. CSP does not cover top-level navigation.

## Install the VS Code extension

There is no build step (plain JavaScript, no dependencies).

- **Try it:** open this folder in VS Code and press `F5` to launch an Extension Development Host.
- **Install permanently:** `npx @vscode/vsce package --allow-missing-repository`, then `code --install-extension mlirviz-0.0.1.vsix`.

## Tests

`npm test` (Node 18 or newer; developed on Node 22). Covers the dump parser, the large-file indexer (checked against the parser with random chunk splits), weight stripping (streaming and whole), the line diff, and a smoke test of the VS Code extension against a fake VS Code API.

## Limits

- The diff is a text diff, so SSA renumbering (`%3` → `%4`) shows up as changes.
- The VS Code extension reads the whole file into memory; use the browser version for dumps over a few hundred MB.
- "Changed" is decided by a 32-bit hash of each snapshot's non-blank lines: snapshots that differ only in blank lines count as unchanged.
