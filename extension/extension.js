const vscode = require('vscode');
const { createHash } = require('node:crypto');
const { planCellExecution, executeCellPlan } = require('./cellExecution');
const { createCellOutputs } = require('./cellOutputs');

const childDelimiter = /^#[ \t]?%%>/;
const rootDelimiter = /^#[ \t]?%%/;
function isScript(document) {
    return document.languageId === 'julia' && document.uri.scheme === 'file' &&
        document.fileName.toLowerCase().endsWith('.jl') &&
        document.lineAt(0).text !== '### A Pluto.jl notebook ###';
}

function isEmpty(document) {
    return document.lineCount === 1 && document.lineAt(0).text.length === 0;
}

function cellAt(cells, line) {
    const firstAfter = cells.findIndex(cell => cell.start > line);
    return cells[(firstAfter === -1 ? cells.length : firstAfter) - 1];
}

function cellEnd(document, end) {
    return end === document.lineCount ? document.lineAt(end - 1).range.end : new vscode.Position(end, 0);
}

function appendCell(cells, end, start, parentStart, explicit) {
    const cell = { start, end, ownEnd: end, parentStart, explicit };
    cells.push(cell);
    return cell;
}

function insideJuliaLiteral(tree, offset) {
    // Interpolated expressions can contain line comments inside an enclosing literal.
    for (let node = tree.resolveInner(offset, 1); node; node = node.parent) {
        if (node.name === 'BlockComment' || /(?:String|Command)Literal$/.test(node.name)) return true;
    }
    return false;
}

function buildCells(document, patterns) {
    const end = document.lineCount;
    const markers = [];
    let hasChildren = false;
    let syntaxTree;
    let mightContainLiteral = false;
    let offset = 0;
    const eolWidth = document.eol === vscode.EndOfLine.CRLF ? 2 : 1;
    for (let line = 0; line < end; line++) {
        const source = document.lineAt(line).text;
        const child = childDelimiter.test(source);
        const configured = !child && patterns.some(pattern => pattern.test(source));
        if (child || configured || rootDelimiter.test(source)) {
            let insideLiteral = false;
            if (mightContainLiteral) {
                syntaxTree ??= require('@plutojl/lezer-julia').parser.parse(document.getText());
                insideLiteral = insideJuliaLiteral(syntaxTree, offset + Math.max(0, source.search(/\S/)));
            }
            if (!insideLiteral) {
                markers.push({ line, child, configured });
                hasChildren ||= child;
            }
        }
        mightContainLiteral ||= /["`]|#=/.test(source);
        offset += source.length + eolWidth;
    }

    const headings = hasChildren ? markers : markers.filter(marker => marker.configured);
    const cells = [];
    let parent;
    let previous;
    if (headings[0]?.line !== 0) {
        parent = previous = appendCell(cells, end, 0, null, false);
    }

    for (const { line, child } of headings) {
        if (previous) previous.ownEnd = line;
        if (child && parent) {
            if (previous !== parent) previous.end = line;
            previous = appendCell(cells, end, line, parent.start, true);
        } else {
            if (previous) previous.end = line;
            if (parent) parent.end = line;
            parent = previous = appendCell(cells, end, line, null, true);
        }
    }
    return cells;
}

function indentationFolds(document, start, end, tabSize) {
    const ranges = [];
    const levels = [];
    let previous;
    for (let line = start; line < end; line++) {
        const source = document.lineAt(line);
        if (source.isEmptyOrWhitespace) continue;
        let indent = 0;
        for (const character of source.text.slice(0, source.firstNonWhitespaceCharacterIndex)) {
            indent += character === '\t' ? tabSize - indent % tabSize : 1;
        }
        while (levels.length && levels.at(-1).indent >= indent) {
            ranges.push(new vscode.FoldingRange(levels.pop().line, line - 1));
        }
        if (previous && previous.indent < indent) levels.push(previous);
        previous = { line, indent };
    }
    for (const { line } of levels) ranges.push(new vscode.FoldingRange(line, end - 1));
    return ranges;
}

async function newNotebook() {
    const cell = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, '', 'julia');
    const notebook = new vscode.NotebookData([cell]);
    notebook.metadata = {
        metadata: {
            kernelspec: { display_name: 'Julia 1.13', language: 'julia', name: 'julia-1.13' },
            language_info: { name: 'julia', file_extension: '.jl', mimetype: 'application/julia' }
        }
    };
    const document = await vscode.workspace.openNotebookDocument('jupyter-notebook', notebook);
    await vscode.window.showNotebookDocument(document);
}

function activate(context) {
    const { window, workspace, languages, commands, Position, Range } = vscode;
    const headingStyle = window.createTextEditorDecorationType({
        isWholeLine: true,
        borderStyle: 'solid',
        borderWidth: '2px 0 0 0',
        light: { borderColor: '#73849a', backgroundColor: 'rgba(65, 96, 130, 0.14)' },
        dark: { borderColor: '#8496ad', backgroundColor: 'rgba(140, 167, 201, 0.18)' }
    });
    const titleColor = new vscode.ThemeColor('juliaScriptCells.headingForeground');
    const titleStyle = window.createTextEditorDecorationType({
        color: titleColor,
        fontWeight: '600'
    });
    const railStyle = window.createTextEditorDecorationType({
        isWholeLine: true,
        borderWidth: '0 0 0 2px',
        borderStyle: 'solid',
        borderColor: new vscode.ThemeColor('focusBorder')
    });
    const childHeadingStyle = window.createTextEditorDecorationType({
        isWholeLine: true,
        borderStyle: 'solid',
        borderWidth: '1px 0 0 2px',
        light: { borderColor: '#477f82', backgroundColor: 'rgba(59, 119, 123, 0.10)' },
        dark: { borderColor: '#578f91', backgroundColor: 'rgba(94, 162, 166, 0.10)' }
    });
    const numberStyle = window.createTextEditorDecorationType({
        after: {
            color: titleColor,
            fontWeight: 'bold',
            margin: '0 1em 0 0'
        }
    });
    let headingCache = new WeakMap();
    const modeSettings = () => workspace.getConfiguration('juliaScriptCells');
    let researchMode = modeSettings().get('researchMode', true);
    const outputs = createCellOutputs(vscode, context, runFingerprint, () => researchMode);
    const modeButton = window.createStatusBarItem('juliaMode', vscode.StatusBarAlignment.Left, 110);
    modeButton.name = 'Julia Mode Switch';
    modeButton.command = 'juliaScriptCells.toggleMode';

    function updateModeButton() {
        const current = researchMode ? 'Research Mode' : 'Editor Mode';
        const next = researchMode ? 'Editor Mode' : 'Research Mode';
        modeButton.text = `$(${researchMode ? 'beaker' : 'code'}) Julia ${current} $(arrow-swap)`;
        modeButton.tooltip = `${current}. Click to switch to ${next}.`;
        modeButton.accessibilityInformation = { label: modeButton.tooltip, role: 'button' };
        modeButton.show();
    }

    function cellIndex(document) {
        const cached = headingCache.get(document);
        if (cached?.version === document.version) return cached;

        const patterns = [];
        for (const pattern of workspace.getConfiguration('julia', document.uri)
            .get('cellDelimiters', ['^[ \\t]?#[ \\t]#+', '^##(?!#)', '^#(\\s?)%%'])) {
            try {
                patterns.push(new RegExp(pattern));
            } catch (error) {
                console.warn(`Invalid Julia cell delimiter: ${pattern}`, error);
            }
        }
        const cells = buildCells(document, patterns);
        const index = {
            version: document.version,
            cells,
            hasCells: cells.some(cell => cell.explicit),
            delimiterKey: JSON.stringify(patterns.map(pattern => pattern.source))
        };
        headingCache.set(document, index);
        return index;
    }

    function runFingerprint(document, index = cellIndex(document)) {
        return index.runFingerprint ??= createHash('sha256')
            .update(index.delimiterKey + '\0')
            .update(document.getText(), 'utf16le')
            .digest('hex');
    }

    function matchesCellSource(document, fingerprint) {
        if (runFingerprint(document) === fingerprint) return true;
        window.setStatusBarMessage('The script has changed. Click the cell control again.', 3000);
        return false;
    }

    function decorate(editor) {
        const document = editor.document;
        const cells = researchMode && isScript(document) ? cellIndex(document).cells : [];
        const roots = [];
        const children = [];
        const numbers = [];
        let rootNumber = 0;
        let childNumber = 0;
        for (const cell of cells) {
            if (cell.parentStart === null) {
                rootNumber++;
                childNumber = 0;
            } else {
                childNumber++;
            }
            if (!cell.explicit && cells.length === 1) continue;
            const line = document.lineAt(cell.start);
            const indent = line.firstNonWhitespaceCharacterIndex;
            const prefix = new Range(cell.start, indent, cell.start, indent);
            const headings = cell.parentStart === null ? roots : children;
            // An implicit first cell may start with executable code. Color only its virtual label.
            headings.push(cell.explicit ? line.range : prefix);
            const number = String(rootNumber).padStart(2, '0') + (childNumber ? `.${childNumber}` : '');
            // This placement keeps CodeLens at the start of the label, after any child indent.
            numbers.push({
                range: prefix,
                renderOptions: {
                    before: childNumber ? { contentText: ' ', width: '1.3em' } : undefined,
                    after: { contentText: `CELL ${number}` }
                }
            });
        }
        editor.setDecorations(headingStyle, roots);
        editor.setDecorations(titleStyle, [...roots, ...children]);
        editor.setDecorations(childHeadingStyle, children);
        editor.setDecorations(numberStyle, numbers);
    }

    const lensesChanged = new vscode.EventEmitter();
    let activeCell;

    function refreshActiveCell() {
        const editor = window.activeTextEditor;
        const document = editor?.document;
        const index = researchMode && document && isScript(document) ? cellIndex(document) : undefined;
        const cell = index && cellAt(index.cells, editor.selection.active.line);
        const current = cell && { editor, cell, usePlanner: !isEmpty(document), hasCells: index.hasCells };
        if (Boolean(current) !== Boolean(activeCell)) {
            void commands.executeCommand('setContext', 'juliaScriptCells.canInsert', Boolean(current));
        }
        const canDelete = Boolean(cell?.explicit);
        if (canDelete !== Boolean(activeCell?.cell.explicit)) {
            void commands.executeCommand('setContext', 'juliaScriptCells.canDelete', canDelete);
        }
        const canInsertChild = Boolean(cell?.parentStart === null && !isEmpty(document));
        if (canInsertChild !== Boolean(activeCell?.canInsertChild)) {
            void commands.executeCommand('setContext', 'juliaScriptCells.canInsertChild', canInsertChild);
        }
        const canFold = Boolean(cell && (cell.explicit || index.cells.length > 1) && cell.end > cell.start + 1);
        if (canFold !== Boolean(activeCell?.canFold)) {
            void commands.executeCommand('setContext', 'juliaScriptCells.canFold', canFold);
        }
        if (Boolean(current?.usePlanner) !== Boolean(activeCell?.usePlanner)) {
            void commands.executeCommand('setContext', 'juliaScriptCells.usePlanner', Boolean(current?.usePlanner));
        }
        if (Boolean(current?.hasCells) !== Boolean(activeCell?.hasCells)) {
            void commands.executeCommand('setContext', 'juliaScriptCells.hasCells', Boolean(current?.hasCells));
        }
        if (current?.editor !== activeCell?.editor || current?.cell !== activeCell?.cell) {
            if (activeCell && activeCell.editor !== editor) activeCell.editor.setDecorations(railStyle, []);
            if (cell) {
                const end = document.lineAt(cell.ownEnd - 1).range.end;
                editor.setDecorations(railStyle, [new Range(cell.start, 0, end.line, end.character)]);
            } else if (activeCell?.editor === editor) {
                editor?.setDecorations(railStyle, []);
            }
            activeCell = current && { ...current, canInsertChild, canFold };
            lensesChanged.fire();
        }
    }

    const selector = { language: 'julia', scheme: 'file' };
    const foldsChanged = new vscode.EventEmitter();
    const foldingProvider = {
        onDidChangeFoldingRanges: foldsChanged.event,
        provideFoldingRanges(document) {
            if (!researchMode || !isScript(document)) return;
            const { cells, hasCells } = cellIndex(document);
            if (!hasCells) return;

            // Providing syntax ranges replaces VS Code's indentation fallback for this document.
            const editor = window.visibleTextEditors.find(candidate => candidate.document === document);
            const tabSize = Number(editor?.options?.tabSize) || 4;
            const ranges = [];
            for (const cell of cells) {
                const hasFold = cell.end > cell.start + 1;
                if (hasFold) ranges.push(new vscode.FoldingRange(cell.start, cell.end - 1, vscode.FoldingRangeKind.Region));
                ranges.push(...indentationFolds(document, cell.start + Number(hasFold), cell.ownEnd, tabSize));
            }
            return ranges;
        }
    };

    const provider = {
        onDidChangeCodeLenses: lensesChanged.event,
        provideCodeLenses(document) {
            if (!researchMode || !isScript(document)) return [];

            const index = cellIndex(document);
            const empty = isEmpty(document);
            const fingerprint = runFingerprint(document, index);
            const uri = document.uri.toString();
            const selected = activeCell?.editor.document === document ? activeCell.cell : undefined;
            const lenses = [];
            let firstChild;
            for (const cell of index.cells) {
                const { start: line, end, ownEnd, parentStart, explicit } = cell;
                const isChild = parentStart !== null;
                const isSelected = line === selected?.start;
                const controls = isSelected || line === selected?.parentStart;
                const hasChildren = ownEnd < end;
                if (!isChild) firstChild = ownEnd;
                const range = document.lineAt(line).range;
                const lens = (icon, label, action, tooltip, inset = '') => lenses.push(new vscode.CodeLens(range, {
                    title: `${inset}$(${icon})\u2009${label}`,
                    command: `juliaScriptCells.${action}`,
                    tooltip, arguments: [uri, line, fingerprint]
                }));
                if (!empty) {
                    const scope = isChild ? 'this child cell' : hasChildren ? 'this cell and all its children' : 'this cell';
                    lens('run', 'Run', 'run', `Run ${scope} in the Julia REPL`);
                }
                if (!empty && controls) {
                    if (isChild ? line !== firstChild : line !== 0) {
                        const above = isChild ? 'Run the preceding sibling child cells in order' : 'Run the preceding cells and their children in order';
                        lens('run-above', 'Run Above', 'runAbove', above);
                    }
                    const below = isChild ? 'Run this child cell and its following siblings' : 'Run from this cell to the end of the file, including child cells';
                    lens('run-below', 'Run Below', 'runBelow', below);
                }
                if (empty || isSelected) {
                    // The word joiner preserves the clickable en space through CodeLens title trimming.
                    const below = isChild ? 'Add a sibling child cell below' : 'Add a cell after this cell and its children';
                    lens('add', 'Add', 'insertBelow', below, empty ? '' : '\u2060\u2002');
                    if (!empty && !isChild) {
                        lens('add', 'Add Child', 'insertChild', 'Add a child cell to this cell');
                    }
                }
                if (isSelected && explicit) {
                    const scope = hasChildren ? 'Delete this cell and its children (Undo available)' : 'Delete this cell heading and code (Undo available)';
                    lens('trash', 'Delete', 'delete', scope);
                }
            }
            return lenses;
        }
    };

    async function runCell(mode, uri, line, fingerprint) {
        if (!researchMode) return;
        if (line === undefined && fingerprint === undefined) {
            const editor = window.activeTextEditor;
            const document = editor?.document;
            if (!document || !isScript(document) || isEmpty(document)) return;
            const index = cellIndex(document);
            if (mode === 'all' && !index.hasCells) return;
            uri = document.uri.toString();
            line = cellAt(index.cells, editor.selection.active.line).start;
            fingerprint = runFingerprint(document, index);
        }
        if (typeof uri !== 'string' || !Number.isInteger(line) || typeof fingerprint !== 'string') return;
        if (mode === 'above' && line === 0) return;
        const julia = vscode.extensions.getExtension('julialang.language-julia');
        if (!julia) return;
        if (!julia.isActive) await julia.activate();
        let editor = window.activeTextEditor;
        if (editor?.document.uri.toString() !== uri) {
            editor = window.visibleTextEditors.find(candidate => candidate.document.uri.toString() === uri);
        }
        const document = editor?.document;
        if (!researchMode || !document || !isScript(document) || !matchesCellSource(document, fingerprint)) return;
        if (editor !== window.activeTextEditor) {
            editor = await window.showTextDocument(document, editor.viewColumn);
            if (editor !== window.activeTextEditor || editor.document !== document ||
                !matchesCellSource(document, fingerprint)) return;
        }
        const index = cellIndex(document);
        if (cellAt(index.cells, line)?.start !== line) return;

        const plan = planCellExecution(index.cells, line, mode);
        const selections = editor.selections;
        const isCurrent = () => document.version === index.version && cellIndex(document) === index;
        const completed = await executeCellPlan(vscode, document, julia.exports, plan, isCurrent,
            outputs.forRun(document, fingerprint, index.cells));
        if (researchMode && completed && plan.nextStart !== undefined && editor === window.activeTextEditor && isCurrent() &&
            editor.selections.length === selections.length &&
            editor.selections.every((selection, i) => selection.isEqual(selections[i]))) {
            const point = new Position(plan.nextStart, 0);
            editor.selection = new vscode.Selection(point, point);
            editor.revealRange(editor.selection);
        }
    }

    async function editCell(operation, uri, line, fingerprint) {
        const editor = window.activeTextEditor;
        if (!researchMode || !editor || !isScript(editor.document)) return;
        const doc = editor.document;
        const anchored = typeof uri === 'string';
        // An identical sibling can move into this line after a deletion. Check the whole source.
        if (anchored && (doc.uri.toString() !== uri || !matchesCellSource(doc, fingerprint))) return;

        const cell = cellAt(cellIndex(doc).cells, line ?? editor.selection.active.line);
        if (!cell || (anchored && cell.start !== line)) return;
        const { start, explicit, parentStart } = cell;
        const end = cellEnd(doc, cell.end);
        if (operation === 'delete') {
            if (!explicit) return;
            const range = new Range(new Position(start, 0), end);
            await editor.edit(edit => edit.delete(range));
            return;
        }

        const addChild = operation === 'child';
        if (addChild && (parentStart !== null || isEmpty(doc))) return;
        const marker = addChild || parentStart !== null ? '# %%>' : '# %%';
        const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
        const prefix = end.character ? eol : '';
        const suffix = cell.end === doc.lineCount ? '' : eol;
        if (await editor.edit(edit => edit.insert(end, prefix + marker + eol + suffix))) {
            const cursor = new Position(end.line + (prefix ? 2 : 1), 0);
            editor.selection = new vscode.Selection(cursor, cursor);
            editor.revealRange(editor.selection);
        }
    }

    function setCellFold(fold) {
        const editor = window.activeTextEditor;
        if (!activeCell?.canFold || activeCell.editor !== editor) return;
        const { start } = activeCell.cell;
        if (fold && editor.selection.active.line !== start) {
            const point = new Position(start, 0);
            editor.selection = new vscode.Selection(point, point);
        }
        return commands.executeCommand(fold ? 'editor.fold' : 'editor.unfold', { selectionLines: [start], levels: 1 });
    }

    context.subscriptions.push(modeButton,
        commands.registerCommand('juliaScriptCells.toggleMode', () =>
            modeSettings().update('researchMode', !modeSettings().get('researchMode', true), vscode.ConfigurationTarget.Global)),
        headingStyle, titleStyle, railStyle, childHeadingStyle, numberStyle, lensesChanged, foldsChanged,
        languages.registerCodeLensProvider(selector, provider),
        languages.registerFoldingRangeProvider(selector, foldingProvider),
        commands.registerCommand('juliaScriptCells.run', (...args) => runCell('run', ...args)),
        commands.registerCommand('juliaScriptCells.runAll', () => runCell('all')),
        commands.registerCommand('juliaScriptCells.runAbove', (...args) => runCell('above', ...args)),
        commands.registerCommand('juliaScriptCells.runBelow', (...args) => runCell('below', ...args)),
        commands.registerCommand('juliaScriptCells.runAndMove', () => runCell('runAndMove')),
        commands.registerCommand('juliaScriptCells.insertBelow', (...args) => editCell('sibling', ...args)),
        commands.registerCommand('juliaScriptCells.insertChild', (...args) => editCell('child', ...args)),
        commands.registerCommand('juliaScriptCells.delete', (...args) => editCell('delete', ...args)),
        commands.registerCommand('juliaScriptCells.fold', () => setCellFold(true)),
        commands.registerCommand('juliaScriptCells.unfold', () => setCellFold(false)),
        commands.registerCommand('juliaScriptCells.newNotebook', newNotebook),
        commands.registerCommand('juliaScriptCells.showPlotPane', () =>
            commands.executeCommand('language-julia.show-plotpane')),
        window.onDidChangeActiveTextEditor(refreshActiveCell),
        window.onDidChangeTextEditorSelection(({ textEditor }) => {
            if (textEditor === window.activeTextEditor) refreshActiveCell();
        }),
        window.onDidChangeVisibleTextEditors(editors => {
            editors.forEach(decorate);
            outputs.visible(editors);
        }),
        window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => outputs.viewport(textEditor)),
        window.tabGroups.onDidChangeTabs(({ opened, closed, changed }) => {
            if ([...opened, ...closed, ...changed].some(tab => /(?:^|-)jlplotpane$/.test(tab.input?.viewType ?? ''))) {
                outputs.plotLayoutChanged();
            }
        }),
        workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
            if (contentChanges.length === 0) return;
            window.visibleTextEditors.filter(editor => editor.document === document).forEach(decorate);
            const earliestLine = contentChanges.reduce((earliest, change) => Math.min(earliest, change.range.start.line), Infinity);
            outputs.changed(document, earliestLine, isScript(document) ? cellIndex(document) : undefined);
            if (window.activeTextEditor?.document === document) refreshActiveCell();
        }),
        workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('juliaScriptCells.researchMode')) {
                researchMode = modeSettings().get('researchMode', true);
                updateModeButton();
                window.visibleTextEditors.forEach(decorate);
                outputs.visible(window.visibleTextEditors);
                refreshActiveCell();
                lensesChanged.fire();
                foldsChanged.fire();
            }
            if (!event.affectsConfiguration('julia.cellDelimiters')) {
                if (event.affectsConfiguration('editor.wordWrap') || event.affectsConfiguration('editor.wordWrapColumn')) {
                    outputs.visible(window.visibleTextEditors);
                }
                return;
            }
            headingCache = new WeakMap();
            window.visibleTextEditors.forEach(decorate);
            outputs.invalidate();
            refreshActiveCell();
            lensesChanged.fire();
            foldsChanged.fire();
        })
    );
    updateModeButton();
    window.visibleTextEditors.forEach(decorate);
    refreshActiveCell();
}

exports.activate = activate;
