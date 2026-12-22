const { executeWithOutput } = require('./cellCapture');

function planCellExecution(cells, line, mode) {
    const target = mode === 'all' ? cells[0] : cells.find(cell => cell.start === line);
    if (!target) return undefined;

    const scope = cells.filter(cell => cell.parentStart === target.parentStart);
    const index = scope.indexOf(target);
    let selected;
    switch (mode) {
        case 'all':
            selected = scope;
            break;
        case 'run':
        case 'runAndMove':
            selected = [target];
            break;
        case 'above':
            selected = scope.slice(0, index);
            break;
        case 'below':
            selected = scope.slice(index);
            break;
        default:
            return undefined;
    }

    if (target.parentStart === null && selected.length > 0) {
        const first = selected[0].start;
        const end = selected[selected.length - 1].end;
        selected = cells.filter(cell => cell.start >= first && cell.start < end);
    }

    const ranges = [];
    for (const cell of selected) {
        const start = cell.explicit ? cell.start + 1 : cell.start;
        ranges.push({ cellStart: cell.start, child: cell.parentStart !== null, start, end: cell.ownEnd });
    }
    const nextStart = mode === 'runAndMove' ? scope[index + 1]?.start : undefined;
    return { ranges, nextStart };
}

let pendingExecution = Promise.resolve();

// Console submissions and whole cell groups share one Julia REPL.
function queueExecution(task) {
    const execution = pendingExecution.then(task);
    pendingExecution = execution.catch(() => {});
    return execution;
}

function executeCellPlan(vscode, document, julia, plan, isCurrent, output, progress, plots) {
    return queueExecution(() => evaluate(vscode, document, julia, plan, isCurrent, output, progress, plots));
}

async function evaluate(vscode, document, julia, plan, isCurrent, output, progress, plots) {
    if (!plan || !isCurrent()) return false;
    if (plan.ranges.length === 0) return true;
    if (typeof julia?.executeInREPL !== 'function') {
        void vscode.window.showErrorMessage('Julia Script Cells could not run code with the installed Julia extension. Check that the Julia extension is up to date.');
        return false;
    }

    const config = vscode.workspace.getConfiguration('julia', document.uri);
    if (config.get('execution.saveOnEval') === true && !await document.save()) {
        void vscode.window.showErrorMessage('Julia could not save the script. No cells were run.');
        return false;
    }
    const options = {
        filename: document.fileName,
        column: 0,
        mod: config.get('execution.module') || 'Main',
        showCodeInREPL: config.get('execution.codeInREPL') === true,
        showResultInREPL: true,
        showErrorInREPL: true,
        softscope: true
    };

    if (!isCurrent()) return false;
    output.clear(plan.ranges);
    let completed = true;
    // Refresh open tables once per run, including groups ending in blank cells.
    let last = plan.ranges.length - 1;
    if (plots?.variables?.tables?.().length) {
        while (last > 0) {
            const { start, end } = plan.ranges[last];
            if (start < end && document.getText(new vscode.Range(new vscode.Position(start, 0),
                document.lineAt(end - 1).range.end)).trim()) break;
            --last;
        }
    }
    for (const [index, cell] of plan.ranges.entries()) {
        if (!isCurrent()) return false;
        const { start, end } = cell;
        if (start === end) continue;
        const range = new vscode.Range(new vscode.Position(start, 0), document.lineAt(end - 1).range.end);
        const code = document.getText(range);
        if (!code.trim()) continue;
        progress(cell, index + 1);
        let result;
        try {
            result = await executeWithOutput(julia, code, { ...options, line: start }, plots, index === last);
        } catch (error) {
            result = { stackframe: [], inline: `Julia execution failed. ${error.message || error}` };
        }
        if (!isCurrent()) return false;
        result ??= { stackframe: [], inline: 'No response from Julia. Check the Julia REPL before running again.' };
        output.show(cell, result);
        if (result.stackframe) {
            const summary = result.inline?.split('\n')[0] || 'Check the Julia REPL for details.';
            vscode.window.setStatusBarMessage(`Julia stopped at line ${start + 1} · ${summary}`, 5000);
            completed = false;
            break;
        }
    }
    await output.settle(isCurrent);
    return completed && isCurrent();
}

module.exports = { planCellExecution, executeCellPlan, queueExecution };
