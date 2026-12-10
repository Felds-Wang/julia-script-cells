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

function executeCellPlan(vscode, document, julia, plan, isCurrent, output) {
    // Keep a multi-cell action together while yielding between evaluations to detect Julia errors.
    const execution = pendingExecution.then(() => evaluate(vscode, document, julia, plan, isCurrent, output));
    pendingExecution = execution.catch(() => {});
    return execution;
}

async function evaluate(vscode, document, julia, plan, isCurrent, output) {
    if (!plan || !isCurrent()) return false;
    if (plan.ranges.length === 0) return true;
    if (typeof julia?.executeInREPL !== 'function') {
        void vscode.window.showErrorMessage('Julia Script Cells could not run code with the installed Julia extension. Check that the Julia extension is up to date.');
        return false;
    }

    const config = vscode.workspace.getConfiguration('julia', document.uri);
    if (config.get('execution.saveOnEval') === true) await document.save();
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
    for (const cell of plan.ranges) {
        if (!isCurrent()) return false;
        const { start, end } = cell;
        if (start === end) continue;
        const range = new vscode.Range(new vscode.Position(start, 0), document.lineAt(end - 1).range.end);
        const code = document.getText(range);
        if (!code.trim()) continue;
        const result = await executeWithOutput(julia, code, { ...options, line: start });
        if (!isCurrent()) return false;
        if (result) output.show(cell, result);
        if (!result || result.stackframe) {
            if (result?.inline) vscode.window.setStatusBarMessage(`Julia: ${result.inline}`, 3500);
            completed = false;
            break;
        }
    }
    await output.settle(isCurrent);
    return completed && isCurrent();
}

module.exports = { planCellExecution, executeCellPlan };
