# Julia Script Cells for VS Code and Positron

Work through a regular Julia script one cell at a time. Run a parent cell and its children together, and inspect each result directly below its code. In Positron the cells share one Julia session with **Variables**, **Data Explorer**, **Console** and **Plots**. VS Code sends figures to **Julia Plots**. Click **Julia Research Mode** in the status bar to switch back to **Julia Editor Mode** in the same file.

Felds-Wang developed Julia Script Cells in collaboration with OpenAI's GPT.

[Install or update for VS Code](#vs-code) · [Install or update for Positron on macOS](#positron-on-macos)

## Research color themes

Open **Preferences: Color Theme** (⌘K then ⌘T on macOS, Ctrl+K then Ctrl+T on Windows and Linux) and choose **Julia Research Light** or **Julia Research Dark**. To switch back, choose your previous theme in the same menu. The installer leaves your theme selection alone.

In Positron, the editor, Console and Variables use different background tones. The sidebar headings mark the boundary between Variables and Plots. Both themes keep the plot canvas white, so white figure margins blend in. Data Explorer uses a soft selection fill with a stronger outer edge. Parent cells have blue headings, children use teal, and inline results have a separate background. Changing themes keeps the current session and its results.

## See it in action

These screenshots show Julia Script Cells 1.4.3 running in Positron 2026.10.2 on macOS with Julia 1.13.4.

Open the [fixed-term annuity example](examples/income_annuity.jl) and click **Run** on *Fixed-term annuity*. The first child calculates the present value of ten year-end payments of 1,000 at 3%. The second child raises the discount rate to 5% and shows how much the value falls. Each result and its execution time appear beneath the code that produced them.

![Positron showing a parent and two child cells with their execution times. The base present value is 8530.2 and the change at the higher rate is -808.47.](docs/images/nested-cell-results.png)

The third child, *Compare discount rates*, prints 15 rows. Click **Expand** to see the full table or drag the scrollbar to read it in place. Click **Collapse** to return to the seven-line preview. The calculation runs only once.

The table uses Julia's standard library. To plot the same values, install PlotlyBase once in your active Julia environment (`using Pkg; Pkg.add("PlotlyBase")`), then run *Rate sensitivity*. With Julia Script Cells 1.8.0 in Positron, the curve opens in **Plots**. The older screenshot below shows the optional **Julia Plots** tab.

![Positron showing a scrollable 15-row rate table with an Expand button and a Julia Plots chart of present value falling as rates rise from 1% to 8%.](docs/images/rate-sensitivity-plot.png)

## Download and install

To upgrade, follow the same steps with the 1.8.0 download. Keep your existing runtime settings. Restart the editor and rerun your cells to see the results.

### VS Code

| Platform | Download | Installation |
| --- | --- | --- |
| Windows | [Windows installer ZIP, version 1.8.0](dist/Julia-Script-Cells-Windows-1.8.0.zip?raw=true) | Extract the entire ZIP and double-click **Install-Julia.cmd**. Use a desktop VS Code installation with Node.js available. The installer can install Julia through WinGet. |
| macOS and Linux | [VS Code extension, version 1.8.0](dist/julia-script-cells-1.8.0.vsix?raw=true) | Install Julia and desktop VS Code, then run the commands below from your download folder. |

```sh
code --install-extension julialang.language-julia
code --install-extension ./julia-script-cells-1.8.0.vsix --force
```

For multiline results below each cell, open **Preferences: Configure Runtime Arguments** in the Command Palette. Add `local.julia-script-cells` to the `enable-proposed-api` array in `argv.json`. If there is no such entry, add `"enable-proposed-api": ["local.julia-script-cells"]` to the root object. Fully quit and reopen VS Code. The Windows installer handles this setting and backs up the configuration files it changes. [Windows installation details](installer/README.md)

### Positron on macOS

Install Julia and Positron, then download the [same VSIX](dist/julia-script-cells-1.8.0.vsix?raw=true). From the folder containing the download, run these commands in Terminal. The path points to Positron's own command-line tool.

```sh
positron_cli="/Applications/Positron.app/Contents/Resources/app/bin/code"
"$positron_cli" --install-extension julialang.language-julia
"$positron_cli" --install-extension ./julia-script-cells-1.8.0.vsix --force
```

For multiline output, add `"enable-proposed-api": ["local.julia-script-cells"]` to the root object in `~/.positron/argv.json`. If the array already exists, append the extension ID. Quit and reopen Positron.

Open a `.jl` file and click **Run** above a cell. The Julia extension starts a REPL in the Terminal. The first cell connects the same REPL to Positron, even if the script never plots anything. If you see duplicate controls, turn off Julia's built-in cell CodeLens actions for Run, Above, Below and Debug in Settings.

### Watch variables in Positron

Open [variables.jl](examples/variables.jl) and run *Base case*. In **Variables**, expand `rates`. Run *Stress scenario* to change `premium` from 1,000 to 1,250 and `rates[2]` from 0.02 to 0.05. Its child creates the matrix `comparison`. Click the variable icon next to the chart in the editor toolbar or run **Julia: Show Variables** to reveal a hidden pane.

- Cells and **Console** submissions update the same workspace. Changes made before an error remain visible. After entering code directly in **Terminal**, click **Refresh Objects** or run another cell.
- Filter by name, sort, expand a row, or copy a value. Matrices show Julia indices. DataFrames expand into columns. The panel shows globals of the current execution module, normally `Main`.
- Previews use bounded samples, up to 100 children per node. Sizes are estimates. Changes outside the sample may not highlight the row. Copying large or nested objects may produce a summary. Delete and Clear are unavailable for this session.
- Turn off **Julia Script Cells: Use Positron Variables** to disable automatic workspace updates and the cell transcript in Console. Plot routing is independent.

### Explore tables in Positron

Open [data_explorer.jl](examples/data_explorer.jl) and run *Payment scenarios*. Double-click `scenarios` in **Variables** to open Positron’s native [Data Explorer](https://positron.posit.co/data-explorer.html). Matrix columns are labeled `V1`, `V2`, and so on. Row numbers refer to the original Julia rows.

1. With DataFrames installed in the active Julia project, run *Claims register*. Double-click `claims`.
2. In the `premium` column menu, choose **Add Filter** → **is greater than**, enter `900` and press Return. Three policies remain.
3. Choose **Sort Ascending** on `claim`. The policy numbers should now read 104, 105, 102.
4. Run *Adjust the reserve* or type `claims.claim[2] = 650` in **Console**. The table re-applies the current filters and sorting. If the columns change, it clears these settings.

Data Explorer formats floating-point values using Positron’s display precision. The grid shows small fractions with extra decimal places and uses scientific notation for extreme values. Copy a cell to get its original value. Integer identifiers retain all digits. To give the grid more space, collapse the column summary using the arrow beside it.

Filtering and sorting apply to the full table and leave Julia’s data untouched. The editor loads pages on demand. A group run refreshes open tables at the end or when a cell fails. Use **Refresh Objects** after direct Terminal edits.

The viewer supports standard Julia matrices, bit matrices and DataFrames with ordinary Julia vectors. Use literal text filters. Regular expressions, global search, mixed object sorting and specialized column storage are unsupported. The column summary reports missing counts. Text previews stop at 1,024 characters. Copy a selection for the full text, up to 100,000 cells and 4 MiB at a time.

### Native plots in Positron

Run **Run All Cells** in [income_annuity.jl](examples/income_annuity.jl) after installing PlotlyBase. In **Plots**, drag across the curve to zoom and double-click to reset. Use the arrows to revisit earlier figures. Click the chart icon in the editor toolbar to reveal the pane.

- The extension sends SVG, PNG, JPEG, GIF and Plotly figures to Positron in display order. For interactive Plotly, enable **Jupyter Notebook Renderers** (`ms-toolsai.jupyter-renderers`). No notebook or Python kernel is required.
- After running the annuity example, try `round(base; digits=2)` in **Console**. Direct input in **Terminal** still uses Julia’s own display settings.
- To switch back, turn off **Julia Script Cells: Use Positron Plots** and run the plotting cell again. Unsupported formats and figures over 32 MiB use Julia’s display stack. The native pane was tested with Positron 2026.12.0 on macOS.

## Try it in a Julia file

Save the following as `savings.jl`. Click **Run** on *Annual balance*. The parent displays the principal, and the child displays the balance after one year. Change the rate and click the child's **Run** to recalculate only that value in the shared Julia REPL.

```julia
# %% Annual balance
principal = 1000

# %%> Interest scenario
rate = 0.05
principal * (1 + rate)
```

| Action | On a parent | On a child |
| --- | --- | --- |
| Run | Run the parent's own code, then its children | Run this child |
| Run Above | Run preceding parents and their children | Run earlier siblings |
| Run Below | Run this parent and subsequent parents, including their children | Run this child and its later siblings |
| Run All Cells | Run the entire file from the beginning | Same |

Use **Add** for a sibling and **Add Child** for a child. **Delete** removes one cell. **Delete Group** asks for confirmation before removing a parent and its children. When a script begins with child markers and has no parent, those cells run and delete independently until the next parent heading. In either mode, the heading lines in the file define the boundaries. Deleting a heading merges the remaining code on either side.

### Keyboard shortcuts

Press **Alt+Enter** to run the current cell. **Alt+Shift+Enter** runs it and moves to the next cell at the same level, if there is one. On macOS, use **Option** for **Alt**.

If the Julia extension handles these shortcuts and the elapsed time below the cell stays unchanged, open **Preferences: Open Keyboard Shortcuts (JSON)** in the Command Palette. Add these two entries to the existing array. They apply only to Julia scripts in Research Mode.

```json
[
  { "key": "alt+enter", "command": "juliaScriptCells.run", "when": "editorTextFocus && editorLangId == julia && juliaScriptCells.usePlanner" },
  { "key": "alt+shift+enter", "command": "juliaScriptCells.runAndMove", "when": "editorTextFocus && editorLangId == julia && juliaScriptCells.usePlanner" }
]
```

## Inspect results

- The active cell has a light tint. **Running** and **Queued** show which cell Julia is working on and which run is waiting. The status bar shows progress. Repeated clicks while the same work is pending do not run it again.
- Each cell shows its returned value, printed output or error, and elapsed execution time. The first run can include Julia compilation. Run All stops at the first error and puts the error above any earlier log messages.
- Results up to 12 lines open in full. Longer results start with a seven-line preview. For results over seven lines, click **Expand** or **Collapse** beside the elapsed time to resize the result without rerunning the cell. The expanded view fits up to 24 lines.
- Hover over the result and click **Copy** to copy the captured text, including the rows outside the preview. Julia may abbreviate large data structures. The extension captures up to 64 KiB of printed output and another 64 KiB of the returned value.
- Expanding and collapsing keep your place where possible. Drag the scrollbar to read the rest or hold **Alt** (**Option** on macOS) while scrolling inside the result. Scrolling normally moves the editor.
- Fold a child to hide its source and result together. Fold a parent to collapse its whole group.
- Use **Julia: Open Plot Pane** to reveal **Plots** in Positron or **Julia Plots** in VS Code.
- Results live in the editor session. Editing a cell clears affected results, while REPL variables retain their values. Use a fresh REPL and **Run All Cells** to check a script from a clean state.
- If the inset API is unavailable, or word wrapping leaves no suitable space for an inset, the extension uses a compact preview with the output available on hover.

## Build from source

The build uses Node.js, npm and Python 3. The variable inspection tests use Julia and also check DataFrames when available.

```sh
cd extension
npm ci --ignore-scripts
npm test
julia --startup-file=no verifyVariables.jl
julia --startup-file=no verifyTableOrder.jl
julia --startup-file=no verifyDataExplorer.jl
python3 build_vsix.py
```

The VSIX is written to `dist/`. You can download, install, and use Julia Script Cells. The packaged parser dependencies and the Windows installer's JSONC parser include their upstream license notices.
