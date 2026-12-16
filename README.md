# Julia Script Cells for VS Code and Positron

Work through a regular Julia script one cell at a time. Run a parent cell and its children together, inspect each result directly below its code, and send figures to Julia Plots. Click **Julia Research Mode** in the status bar to switch back to **Julia Editor Mode** in the same file.

Felds-Wang developed Julia Script Cells in collaboration with OpenAI's GPT.

[Install or update for VS Code](#vs-code) · [Install or update for Positron on macOS](#positron-on-macos)

## See it in action

These screenshots show Julia Script Cells 1.4.3 running in Positron 2026.10.2 on macOS with Julia 1.13.4.

Open the [fixed-term annuity example](examples/income_annuity.jl) and click **Run** on *Fixed-term annuity*. The first child calculates the present value of ten year-end payments of 1,000 at 3%. The second child raises the discount rate to 5% and shows how much the value falls. Each result and its execution time appear beneath the code that produced them.

![Positron showing a parent and two child cells with their execution times. The base present value is 8530.2 and the change at the higher rate is -808.47.](docs/images/nested-cell-results.png)

The third child, *Compare discount rates*, prints 15 rows. Click **Expand** to see the full table or drag the scrollbar to read it in place. Click **Collapse** to return to the seven-line preview. The calculation runs only once.

The table uses Julia's standard library. To plot the same values, install PlotlyBase once in your active Julia environment (`using Pkg; Pkg.add("PlotlyBase")`), then run *Rate sensitivity*. The curve opens in **Julia Plots** beside the script.

![Positron showing a scrollable 15-row rate table with an Expand button and a Julia Plots chart of present value falling as rates rise from 1% to 8%.](docs/images/rate-sensitivity-plot.png)

## Download and install

To upgrade, follow the same steps with the 1.4.3 download. Keep your existing runtime settings. Restart the editor and rerun your cells to see the new output controls.

### VS Code

| Platform | Download | Installation |
| --- | --- | --- |
| Windows | [Windows installer ZIP, version 1.4.3](dist/Julia-Script-Cells-Windows-1.4.3.zip?raw=true) | Extract the entire ZIP and double-click **Install-Julia.cmd**. Use a desktop VS Code installation with Node.js available. The installer can install Julia through WinGet. |
| macOS and Linux | [VS Code extension, version 1.4.3](dist/julia-script-cells-1.4.3.vsix?raw=true) | Install Julia and desktop VS Code, then run the commands below from your download folder. |

```sh
code --install-extension julialang.language-julia
code --install-extension ./julia-script-cells-1.4.3.vsix --force
```

For multiline results below each cell, open **Preferences: Configure Runtime Arguments** in the Command Palette. Add `local.julia-script-cells` to the `enable-proposed-api` array in `argv.json`. If there is no such entry, add `"enable-proposed-api": ["local.julia-script-cells"]` to the root object. Fully quit and reopen VS Code. The Windows installer handles this setting and backs up the configuration files it changes. [Windows installation details](installer/README.md)

### Positron on macOS

Install Julia and Positron, then download the [same VSIX](dist/julia-script-cells-1.4.3.vsix?raw=true). From the folder containing the download, run these commands in Terminal. The path points to Positron's own command-line tool.

```sh
positron_cli="/Applications/Positron.app/Contents/Resources/app/bin/code"
"$positron_cli" --install-extension julialang.language-julia
"$positron_cli" --install-extension ./julia-script-cells-1.4.3.vsix --force
```

For multiline output, add `"enable-proposed-api": ["local.julia-script-cells"]` to the root object in `~/.positron/argv.json`. If the array already exists, append the extension ID. Quit and reopen Positron.

Open a `.jl` file and click **Run** above a cell. The Julia extension starts a REPL in the Terminal and sends figures to the **Julia Plots** editor tab. If you see duplicate controls, turn off Julia's built-in cell CodeLens actions for Run, Above, Below and Debug in Settings.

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

Use **Add** for a sibling and **Add Child** for a child. **Delete** on a parent removes its children too. In either mode, the heading lines in the file define the boundaries. Deleting a heading merges the remaining code on either side.

## Inspect results

- Each cell shows its returned value, printed output or error, and elapsed execution time. The first run can include Julia compilation. Run All stops at the first error.
- Results up to 12 lines open in full. Longer results start with a seven-line preview. For results over seven lines, click **Expand** or **Collapse** beside the elapsed time to resize the result without rerunning the cell. The expanded view fits up to 24 lines.
- Drag the scrollbar to read the rest or hold **Alt** (**Option** on macOS) while scrolling inside the result. Scrolling normally moves the editor.
- Fold a child to hide its source and result together. Fold a parent to collapse its whole group.
- Figures from a compatible Julia plotting backend appear in **Julia Plots**. Use **Julia: Open Plot Pane** to bring it back into view.
- Results live in the editor session. Editing a cell clears affected results, while REPL variables retain their values. Use a fresh REPL and **Run All Cells** to check a script from a clean state.
- If the inset API is unavailable, or word wrapping leaves no suitable space for an inset, the extension uses a compact preview with the output available on hover.

## Build from source

With Node.js, npm and Python 3 installed:

```sh
cd extension
npm ci --ignore-scripts
npm test
python3 build_vsix.py
```

The VSIX is written to `dist/`. You can download, install, and use Julia Script Cells. The packaged parser dependencies and the Windows installer's JSONC parser include their upstream license notices.
