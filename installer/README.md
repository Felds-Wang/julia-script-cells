# Install or update Julia Script Cells 1.8.0 for VS Code on Windows

1. Install desktop VS Code and Node.js LTS. Open a fresh terminal and check that `code --version` and `node --version` both work. [VS Code download](https://code.visualstudio.com/Download) · [Node.js download](https://nodejs.org/en/download)
2. Extract the Windows installer ZIP. Open the extracted folder and double-click **Install-Julia.cmd**.
3. Fully quit and reopen VS Code. Open a saved `.jl` file and look for **Julia Research Mode** in the status bar. Click it to switch to **Julia Editor Mode** and click again to return.

The installer reuses Julia when it finds an existing installation. If Julia is missing and WinGet is available, it installs Julia from the WinGet catalog. It installs the Julia language extension if needed, adds the bundled Julia Script Cells VSIX, and configures VS Code to show cell results and plots. It creates a backup of each existing configuration file it changes.

For the optional research themes, press **Ctrl+K**, then **Ctrl+T** and choose **Julia Research Light** or **Julia Research Dark**. Choose your previous theme there to switch back.

## PowerShell

Open PowerShell in the extracted folder and run the installer.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

If WinGet is unavailable, install Julia separately. For a Julia executable in a custom location, pass its absolute path to the installer. [Julia download and installation](https://julialang.org/downloads/)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -JuliaPath 'D:\Julia\bin\julia.exe'
```

## Try it

Save this example as `check.jl`.

```julia
# %% Principal
principal = 100

# %%> One year later
principal * 1.05
```

Click **Run All Cells** at the top of the editor. The cells display `100` and `105.0`, each with its own elapsed time. If the status bar is hidden, you can switch modes with **Julia: Toggle Research Mode** in the Command Palette.

To check the output controls, add this cell and run it.

```julia
# %% Annual balances
for year in 1:15
    println("Year $year  ", round(principal * 1.05^year; digits = 2))
end
```

Click **Expand** to see all 15 balances, then **Collapse** to restore the seven-line preview. Drag the scrollbar or hold **Alt** while scrolling to read the remaining rows in the preview.
