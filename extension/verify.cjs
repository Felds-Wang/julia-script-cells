const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

class Position {
    constructor(line, character) {
        Object.assign(this, { line, character });
    }
}
class Range {
    constructor(start, end, finishLine, finishColumn) {
        this.start = typeof start === 'number' ? new Position(start, end) : start;
        this.end = typeof start === 'number' ? new Position(finishLine, finishColumn) : end;
    }
}
class Selection extends Range {
    constructor(start, end) {
        super(start, end);
        this.active = end;
        this.isEmpty = start.line === end.line && start.character === end.character;
    }
    isEqual(other) {
        return ['start', 'end'].every(key =>
            this[key].line === other[key].line && this[key].character === other[key].character);
    }
}
class CodeLens {
    constructor(range, command) { Object.assign(this, { range, command }); }
}
class FoldingRange {
    constructor(start, end, kind) { Object.assign(this, { start, end, kind }); }
}
class EventEmitter {
    event = () => {};
    fire() {}
}
function document(name, source, languageId = 'julia') {
    let lines = source.split('\n');
    return {
        uri: { scheme: 'file', toString: () => 'file:///' + name },
        version: 1,
        fileName: name,
        languageId,
        lineCount: lines.length,
        update(next, changedLines, edit) {
            const nextLines = next.split('\n');
            const firstDifference = lines.findIndex((line, i) => line !== nextLines[i]);
            source = next;
            lines = nextLines;
            this.lineCount = lines.length;
            this.version++;
            const starts = changedLines ?? [firstDifference];
            state.change({ document: this, contentChanges: starts.map(line => ({ range: new Range(line, 0, line, 0), ...edit })) });
        },
        getText(range) {
            if (!range) {
                this.fullReads = (this.fullReads ?? 0) + 1;
                return source;
            }
            const offsetAt = ({ line, character }) => lines.slice(0, line).join('\n').length + (line && 1) + character;
            return source.slice(offsetAt(range.start), offsetAt(range.end));
        },
        lineAt(line) {
            const text = lines[line];
            return {
                text,
                range: new Range(line, 0, line, text.length),
                firstNonWhitespaceCharacterIndex: text.length - text.trimStart().length,
                isEmptyOrWhitespace: text.trim().length === 0
            };
        }
    };
}
function editor(document, viewColumn = 1) {
    return {
        document,
        viewColumn,
        decorations: [],
        edits: [],
        get visibleRanges() { return this.viewport ?? [new Range(0, 0, this.document.lineCount - 1, 0)]; },
        get selection() { return this.selections[0]; },
        set selection(value) { this.selections = [value]; state.select({ textEditor: this }); },
        selections: [cursor(0)],
        setDecorations(style, ranges) { this.decorations[style.index] = ranges; },
        async edit(callback) {
            callback({
                delete: range => this.edits.push(range),
                insert: (position, text) => this.edits.push({ position, text })
            });
            return true;
        },
        revealRange(range, revealType) { this.revealed = range; this.revealType = revealType; }
    };
}
function cursor(line, column = 0) {
    const point = new Position(line, column);
    return new Selection(point, point);
}
const state = { registered: {}, official: [], executed: [], context: {}, folds: [], style: 0, insets: [] };
const first = editor(document('main.jl', 'preamble = true\n\n# %% First\nx = 1\n\n## Second\ny = 2'));
const second = editor(document('other.jl', '# %% First\na = 1\n# %% Second\nb = 2'), 2);
const split = editor(first.document, 3);
const window = {
    activeTextEditor: first,
    visibleTextEditors: [first, second, split],
    createStatusBarItem(id, alignment, priority) {
        state.modeButton = { id, alignment, priority, show() { this.visible = true; } };
        return state.modeButton;
    },
    createTextEditorDecorationType: options => ({ options, index: state.style++ }),
    createWebviewTextEditorInset(editor, line, height, options) {
        if (state.disableInsets) throw new Error('editorInsets is unavailable');
        const inset = {
            editor, line, height, options, webview: {
                onDidReceiveMessage(listener) {
                    this.receive = listener;
                    return { dispose: () => { this.receive = undefined; } };
                }
            },
            onDidDispose(listener) { this.listener = listener; },
            dispose() { this.disposed = true; this.listener?.(); }
        };
        state.insets.push(inset);
        return inset;
    },
    onDidChangeActiveTextEditor: callback => { state.focus = callback; },
    onDidChangeTextEditorSelection: callback => { state.select = callback; },
    onDidChangeVisibleTextEditors: callback => { state.visible = callback; },
    onDidChangeTextEditorVisibleRanges: callback => { state.viewport = callback; },
    tabGroups: { onDidChangeTabs: callback => { state.tabs = callback; } },
    setStatusBarMessage: message => { state.message = message; },
    async showWarningMessage(message, options, action) {
        assert.equal(options.modal, true);
        state.warning = message;
        return state.confirmGroup ? action : undefined;
    },
    async showTextDocument(document, viewColumn) {
        this.activeTextEditor = this.visibleTextEditors.find(editor => editor.document === document && editor.viewColumn === viewColumn);
        state.focus();
        return this.activeTextEditor;
    }
};
const api = {
    window,
    env: { clipboard: { async writeText(text) { state.copied = text; } } },
    workspace: {
        getConfiguration(section, scope) {
            if (section === 'juliaScriptCells') {
                return {
                    get: (key, defaultValue) => state.settings?.[key] ?? defaultValue,
                    async update(key, value, target) {
                        assert.equal(target, api.ConfigurationTarget.Global);
                        state.settings = { ...state.settings, [key]: value };
                        state.config({ affectsConfiguration: setting => setting === section + '.' + key });
                    }
                };
            }
            return { get: (key, defaultValue) => {
                if (section === 'editor') return state.settings?.[key] ?? defaultValue;
                if (key !== 'cellDelimiters') return defaultValue;
                assert.equal(section, 'julia');
                assert.equal(scope.scheme, 'file');
                return state.delimiters ?? defaultValue;
            } };
        },
        onDidChangeTextDocument: callback => { state.change = callback; },
        onDidChangeConfiguration: callback => { state.config = callback; }
    },
    languages: {
        registerCodeLensProvider(selector, provider) { state.provider = provider; },
        registerFoldingRangeProvider(selector, provider) { state.foldingProvider = provider; }
    },
    commands: {
        registerCommand(command, callback) { state.registered[command] = callback; },
        async executeCommand(command, ...args) {
            if (command === 'setContext') state.context[args[0]] = args[1];
            if (command.startsWith('editor.')) state.folds.push([command, args[0].selectionLines[0]]);
            if (command === 'editorScroll') state.scroll = args[0];
            if (!command.startsWith('language-julia.')) return;
            const editor = window.activeTextEditor;
            state.official.push([command, editor.document.fileName, editor.selection.active.line, args.length]);
        }
    },
    extensions: { getExtension: () => ({
        isActive: true,
        exports: { executeInREPL(code, options) {
            state.executed.push([code, options.filename, options.line]);
            return state.onRun?.(code, options) ?? { inline: '✓' };
        } }
    }) },
    Position,
    Range,
    Selection,
    CodeLens,
    FoldingRange,
    FoldingRangeKind: { Region: 3 },
    TextEditorRevealType: { AtTop: 3 },
    StatusBarAlignment: { Left: 1 },
    ConfigurationTarget: { Global: 1 },
    EndOfLine: { LF: 1, CRLF: 2 },
    EventEmitter,
    ThemeColor: class {}
};

// This suite exercises the extension host around a simulated Julia transport.
require.cache[require.resolve('./cellCapture')] = { loaded: true, exports: {
    executeWithOutput: (julia, code, options) => julia.executeInREPL(code, options)
} };
const exportsObject = {};
vm.runInNewContext(fs.readFileSync('extension.js', 'utf8'), { require: name => name === 'vscode' ? api : require(name), exports: exportsObject });
exportsObject.activate({ subscriptions: [] });
const actions = (editor, line) => Array.from(state.provider.provideCodeLenses(editor.document))
    .filter(lens => lens.range.start.line === line);
const names = (editor, line) => actions(editor, line).map(lens => lens.command.title.replace(/^(?:\u2060\u2002)?\$\([^)]+\)\s*/, ''));
const invoke = lens => state.registered[lens.command.command](...lens.command.arguments);
const executed = () => state.executed.splice(0).map(([, filename, line]) => [filename, line]);
const insets = editor => state.insets.filter(inset => inset.editor === editor && !inset.disposed)
    .sort((a, b) => a.line - b.line);

async function checkModeToggle(flat, flatSplit, source) {
    const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    assert.ok(manifest.activationEvents.includes('onStartupFinished'), 'the switch must appear in non-Julia windows');
    const setting = manifest.contributes.configuration.properties['juliaScriptCells.researchMode'];
    assert.equal(setting.default, true);
    assert.equal(setting.scope, 'application');

    const modeButton = state.modeButton;
    const buttonCommand = state.registered['juliaScriptCells.toggleMode'];
    assert.equal(modeButton.visible, true);
    assert.equal(modeButton.alignment, api.StatusBarAlignment.Left);
    assert.equal(modeButton.command, 'juliaScriptCells.toggleMode');
    assert.match(modeButton.text, /Research Mode/);
    assert.match(modeButton.accessibilityInformation.label, /switch to Editor Mode/);
    assert.equal(modeButton.accessibilityInformation.role, 'button');
    const priorSelection = [new Selection(new Position(0, 1), new Position(1, 0)), cursor(3)];
    flat.selections = priorSelection;
    const staleRun = actions(flat, 0)[0];
    const staleAdd = actions(flat, 0).find(lens => lens.command.command === 'juliaScriptCells.insertBelow');

    await buttonCommand();
    assert.equal(state.settings.researchMode, false);
    assert.match(modeButton.text, /Editor Mode/);
    assert.match(modeButton.accessibilityInformation.label, /switch to Research Mode/);
    assert.equal(state.context['juliaScriptCells.usePlanner'], false);
    assert.equal(state.context['juliaScriptCells.canInsert'], false);
    assert.equal(state.context['juliaScriptCells.canDelete'], false);
    assert.equal(state.context['juliaScriptCells.canFold'], false);
    assert.equal(state.context['juliaScriptCells.hasCells'], false);
    assert.equal(state.foldingProvider.provideFoldingRanges(flat.document), undefined);
    for (const view of [flat, flatSplit]) {
        assert.deepEqual(actions(view, 0), []);
        assert.equal(view.decorations.flat().length, 0);
        assert.equal(insets(view).length, 0);
        state.viewport({ textEditor: view });
        assert.equal(insets(view).length, 0, 'scrolling in general mode cannot bring rendered results back');
    }
    await invoke(staleRun);
    await invoke(staleAdd);
    await state.registered['juliaScriptCells.runAll']();
    assert.equal(state.executed.length, 0);
    assert.equal(flat.edits.length, 0);
    assert.equal(flat.document.getText(), source);
    assert.equal(flat.selections, priorSelection);
    assert.equal(window.activeTextEditor, flat);

    await buttonCommand();
    assert.equal(state.settings.researchMode, true);
    assert.match(modeButton.text, /Research Mode/);
    assert.equal(state.context['juliaScriptCells.usePlanner'], true);
    assert.equal(state.context['juliaScriptCells.hasCells'], true);
    for (const view of [flat, flatSplit]) {
        assert.deepEqual(insets(view).map(({ line }) => line), [1, 3]);
        assert.match(insets(view)[0].webview.html, />5<\/pre>/);
        assert.match(insets(view)[1].webview.html, />13<\/pre>/);
    }
    assert.equal(flat.selections, priorSelection);
    assert.equal(window.activeTextEditor, flat);

    await buttonCommand();
    flat.document.update(source.replace('5 + 8', '5 + 9'));
    assert.equal(insets(flat).length, 0);
    await buttonCommand();
    assert.deepEqual(insets(flat).map(({ line }) => line), [1],
        'source edits in general mode invalidate the changed cell before restoration');
    flat.document.update(source);
    assert.deepEqual(insets(flat).map(({ line }) => line), [1, 3], 'exact Undo still restores valid results');
    flat.selection = cursor(0);
    console.log('PASS: mode button hides insets, controls and styles, preserves selections and only restores valid outputs');
}

async function checkBoundaryEdits() {
    const source = [
        '# %% Unaffected', 'unchanged()',
        '# %% First', 'keepBefore()', 'dropTail()',
        '# %% Second', 'dropHead()', 'keepAfter()',
        '# %%> Second child', 'child()',
        '# %% Final', 'later()'
    ].join('\n');
    const file = editor(document('boundaries.jl', source), 8);
    window.visibleTextEditors.push(file);
    state.visible(window.visibleTextEditors);
    await window.showTextDocument(file.document, 8);
    const toggle = state.registered['juliaScriptCells.toggleMode'];
    const runAll = state.registered['juliaScriptCells.runAll'];
    const headings = () => Array.from(file.decorations[4], ({ range, renderOptions }) =>
        [range.start.line, renderOptions.after.contentText]);
    const originalHeadings = [[0, 'CELL 01'], [2, 'CELL 02'], [5, 'CELL 03'],
        [8, 'CELL 03.1'], [10, 'CELL 04']];
    const originalAnchors = [1, 4, 7, 9, 11];
    const anchors = () => insets(file).map(({ line }) => line);
    const folded = () => Array.from(state.foldingProvider.provideFoldingRanges(file.document),
        ({ start, end }) => [start, end]);
    state.onRun = (text, { line }) => ({ inline: `result-${line}`, elapsedNs: 1500 });
    await runAll();
    assert.deepEqual(anchors(), originalAnchors);
    state.executed.length = 0;

    const edits = [
        {
            name: 'removing source on both sides of a retained heading',
            text: source.replace('dropTail()\n', '').replace('dropHead()\n', ''),
            starts: [4, 6],
            headings: [[0, 'CELL 01'], [2, 'CELL 02'], [4, 'CELL 03'], [6, 'CELL 03.1'], [8, 'CELL 04']],
            preserved: [1],
            folds: [[0, 1], [2, 3], [4, 7], [6, 7], [8, 9]],
            code: ['unchanged()', 'keepBefore()', 'keepAfter()', 'child()', 'later()']
        }, {
            name: 'deleting across a parent heading and retaining its child heading',
            text: source.replace('dropTail()\n# %% Second\ndropHead()\n', ''),
            starts: [4],
            headings: [[0, 'CELL 01'], [2, 'CELL 02'], [5, 'CELL 02.1'], [7, 'CELL 03']],
            preserved: [1],
            folds: [[0, 1], [2, 6], [5, 6], [7, 8]],
            code: ['unchanged()', 'keepBefore()\nkeepAfter()', 'child()', 'later()']
        }, {
            name: 'deleting across a child heading',
            text: source.replace('keepAfter()\n# %%> Second child\n', ''),
            starts: [7],
            headings: [[0, 'CELL 01'], [2, 'CELL 02'], [5, 'CELL 03'], [8, 'CELL 04']],
            preserved: [1, 4],
            folds: [[0, 1], [2, 4], [5, 7], [8, 9]],
            code: ['unchanged()', 'keepBefore()\ndropTail()', 'dropHead()\nchild()', 'later()']
        }
    ];
    for (const edit of edits) {
        await toggle();
        file.document.update(edit.text, edit.starts);
        assert.deepEqual(anchors(), []);
        assert.deepEqual(actions(file, 2), []);
        await toggle();
        assert.equal(file.document.getText(), edit.text);
        assert.deepEqual(headings(), edit.headings, edit.name);
        assert.deepEqual(folded(), edit.folds, edit.name);
        assert.deepEqual(anchors(), edit.preserved, 'only unaffected results return');
        await runAll();
        assert.deepEqual(state.executed.splice(0).map(([code]) => code), edit.code, edit.name);
        await toggle();
        file.document.update(source, edit.starts);
        await toggle();
        assert.deepEqual(headings(), originalHeadings, 'Undo restores the original hierarchy');
        assert.deepEqual(anchors(), originalAnchors, 'Undo restores the original result attachments');
    }
    window.visibleTextEditors = window.visibleTextEditors.filter(view => view !== file);
    state.visible(window.visibleTextEditors);
    console.log('PASS: general-mode edits preserve surviving boundaries, merge deleted ones, refresh folds/results, and support exact Undo');
}

async function checkIncrementalEdits() {
    const prefix = '# %% First\n' + 'x = "🌍"\n'.repeat(220);
    const suffix = '# %%> Child\n' + 'y = "note"\n'.repeat(220) + '# """\n# %% Last\n42';
    const file = editor(document('typing.jl', prefix + suffix));
    window.visibleTextEditors.push(file);
    state.visible(window.visibleTextEditors);
    const headings = () => Array.from(file.decorations[4], item => item.range.start.line);
    assert.deepEqual(headings(), [0, 221, 443]);
    const text = 'doc = """\n';
    const rangeOffset = prefix.length;
    file.document.update(prefix + text + suffix, [221], { rangeOffset, rangeLength: 0, text });
    assert.deepEqual(headings(), [0, 444], 'turning code into a multiline string hides the child marker');
    file.document.update(prefix + suffix, [221], { rangeOffset, rangeLength: text.length, text: '' });
    assert.deepEqual(headings(), [0, 221, 443], 'deleting a string opener restores the child marker');
    file.document.update(prefix + '#=\n' + suffix.replace('# """', '=#'), [221, 442]);
    assert.deepEqual(headings(), [0, 444], 'simultaneous edits preserve block comment boundaries');
    const toggle = state.registered['juliaScriptCells.toggleMode'];
    await toggle();
    const reads = file.document.fullReads;
    file.document.update(prefix + suffix, [221, 443]);
    assert.equal(file.document.fullReads, reads, 'Editor Mode skips parsing scripts without results');
    await toggle();
    assert.deepEqual(headings(), [0, 221, 443]);
    window.visibleTextEditors.pop();
    state.visible(window.visibleTextEditors);
    console.log('PASS: incremental Julia edits, UTF-16 offsets, multiline markers and mode changes');
}

async function checkEverydayEdits() {
    const file = editor(document('daily.jl', '\n'), 9);
    const doc = file.document;
    window.visibleTextEditors.push(file);
    await window.showTextDocument(doc, 9);
    assert.deepEqual(names(file, 0), ['Add']);
    await invoke(actions(file, 0)[0]);
    assert.deepEqual(file.edits.pop(), { position: new Position(0, 0), text: '# %%\n' });
    doc.update('# %%\n');
    await state.registered['juliaScriptCells.insertBelow']();
    assert.deepEqual(file.edits.pop(), { position: new Position(1, 0), text: '\n# %%\n' });
    assert.equal(file.selection.active.line, 3);
    doc.update('# %%\n\n# %%\n');
    assert.deepEqual(Array.from(file.decorations[4], item => item.range.start.line), [0, 2]);
    doc.update('# %% Parent\n42\n# %%>\n');
    file.selection = cursor(0);
    await state.registered['juliaScriptCells.insertChild']();
    assert.equal(file.edits.pop().text, '\n# %%>\n', 'adding a second child leaves a line for the first');

    const plain = '# %% First\n42';
    doc.update(plain, [0]);
    file.selection = cursor(0);
    state.onRun = () => ({ inline: '42', elapsedNs: 2400 });
    const plainRun = state.registered['juliaScriptCells.run']();
    assert.equal(await Promise.race([plainRun.then(() => true), pause(0).then(() => false)]), true,
        'plain results release the Julia queue before the next timer tick');
    assert.equal(insets(file).length, 1);
    for (const suffix of ['\n# %%\n', '\n', '\n# %%> A\n', '\n# %%> A\n123', '\n']) {
        doc.update(plain + suffix, [suffix === '\n# %%\n' ? 1 : 2]);
        assert.deepEqual(insets(file).map(out => out.line), [1], 'keep the result above an edited final boundary');
    }
    doc.update(plain + '0', [1]);
    assert.equal(insets(file).length, 0, 'edits to actual code still clear the result');
    doc.update('\n# %%> A\n1\n# %%> B\n2\n# %% End\n3', [0]);
    file.selection = cursor(1);
    executed();
    assert.deepEqual(names(file, 1), ['Run', 'Run Below', 'Add', 'Delete']);
    await invoke(actions(file, 1)[0]);
    assert.deepEqual(executed(), [['daily.jl', 2]], 'an orphan cannot run sibling cells');
    await state.registered['juliaScriptCells.delete']();
    assert.deepEqual(file.edits.pop(), new Range(1, 0, 3, 0));

    state.onRun = () => { throw new Error('REPL disconnected'); };
    await state.registered['juliaScriptCells.runAll']();
    assert.match(insets(file)[0].webview.html, /REPL disconnected/);
    assert.deepEqual(executed(), [['daily.jl', 2]]);
    state.onRun = () => ({ stdout: 'start\rmiddle\r\nend\n'.repeat(10), stackframe: [], inline: 'error <first>' });
    await state.registered['juliaScriptCells.run']();
    const inset = insets(file)[0];
    assert.match(inset.webview.html, /error &lt;first&gt;<\/span>\nstart\nmiddle\nend/);
    assert.match(inset.webview.html, /Expand · 31 lines/);
    inset.webview.receive({ type: 'position', top: 90, left: 12 });
    inset.webview.receive({ type: 'toggle-output' });
    assert.match(insets(file)[0].webview.html, /"top":90,"left":12/);
    assert.equal(insets(file)[0].height, 25);
    insets(file)[0].webview.receive({ type: 'wide-output' });
    assert.equal(insets(file)[0].height, 26);
    insets(file)[0].webview.receive({ type: 'wide-output' });
    assert.equal(insets(file)[0].height, 26, 'a scrollbar can add only one row');
    executed();
    window.visibleTextEditors = window.visibleTextEditors.filter(view => view !== file);
    state.visible(window.visibleTextEditors);
    console.log('PASS: consecutive additions, final-cell edits, orphan boundaries, REPL errors, wide and scrolled results');
}

async function check() {
    assert.deepEqual(names(first, 0), ['Run', 'Run Below', 'Add', 'Add Child']);
    assert.deepEqual(names(first, 2), ['Run']);
    assert.deepEqual(names(first, 5), ['Run']);
    assert.deepEqual(names(second, 0), ['Run']);
    assert.deepEqual(names(second, 2), ['Run']);
    assert.equal(first.decorations[0].length, 3);
    assert.deepEqual(Array.from(first.decorations[4], item => [item.range.start.line, item.renderOptions.after.contentText]),
        [[0, 'CELL 01'], [2, 'CELL 02'], [5, 'CELL 03']]);
    assert.ok(first.decorations[4].every(({ range }) => range.start.character === range.end.character),
        'number labels attach at a point and do not inherit the marker range');
    assert.deepEqual(Array.from(first.decorations[1], range => range.end.character),
        [0, first.document.lineAt(2).text.length, first.document.lineAt(5).text.length],
        'title ink covers all marker text and excludes preamble source');
    assert.equal(first.decorations[2][0].start.line, 0);
    assert.equal(first.decorations[2][0].end.line, 1);
    assert.equal(state.context['juliaScriptCells.usePlanner'], true, 'script shortcuts target the planner for flat cells');

    first.selection = cursor(4);
    assert.deepEqual(names(first, 0), ['Run']);
    assert.deepEqual(names(first, 2), ['Run', 'Run Above', 'Run Below', 'Add', 'Add Child', 'Delete']);
    assert.deepEqual(names(split, 2), names(first, 2));
    assert.equal(first.decorations[2][0].start.line, 2);
    assert.equal(first.decorations[2][0].end.line, 4);
    const [inactiveRun] = actions(first, 5);
    const original = [new Selection(new Position(2, 1), new Position(4, 0)), cursor(1)];
    first.selections = original;
    await invoke(inactiveRun);
    assert.deepEqual(executed(), [['main.jl', 6]]);
    assert.equal(first.selections, original);

    first.selection = cursor(6);
    const [, above, below] = actions(first, 5);
    await invoke(above);
    await invoke(below);
    assert.deepEqual(executed(), [['main.jl', 0], ['main.jl', 3], ['main.jl', 6]]);
    state.onRun = () => { first.selection = cursor(3); };
    await invoke(actions(first, 0)[0]);
    assert.equal(first.selection.active.line, 3);
    state.onRun = undefined;
    executed();

    await invoke(actions(second, 2)[0]);
    assert.deepEqual(executed(), [['other.jl', 3]]);
    assert.equal(window.activeTextEditor, second);
    assert.equal(second.selection.active.line, 0);
    assert.equal(first.decorations[2].length, 0);

    const queuedDelete = actions(second, 0).at(-1);
    second.selection = cursor(3);
    const oldRunLenses = actions(second, 2).slice(0, 3);
    second.document.version++;
    for (const old of oldRunLenses) await invoke(old);
    assert.deepEqual(executed(), [['other.jl', 3], ['other.jl', 1], ['other.jl', 3]],
        'old Run controls stay valid immediately after Undo restores the document');
    assert.equal(second.document.fullReads, 2, 'all lenses and commands share one hash per version');
    await invoke(queuedDelete);
    assert.equal(second.edits.length, 1, 'a rendered Delete still works immediately after undo restores its range');

    state.delimiters = ['^# %% First'];
    state.config({ affectsConfiguration: () => true });
    assert.deepEqual(names(second, 2), [], 'an excluded marker stays ordinary text in a flat script');
    assert.equal(state.context['juliaScriptCells.usePlanner'], true);
    await invoke(oldRunLenses[0]);
    assert.equal(state.executed.length, 0, 'changed delimiters invalidate the previous execution scope');
    assert.match(state.message, /The script has changed/);
    await invoke(queuedDelete);
    assert.equal(second.edits.length, 1, 'changed delimiters cannot widen an old Delete range');
    await state.registered['juliaScriptCells.run']();
    await state.registered['juliaScriptCells.runAndMove']();
    assert.deepEqual(executed(), [['other.jl', 1], ['other.jl', 1]]);
    state.delimiters = undefined;
    state.config({ affectsConfiguration: () => true });

    second.document.getText = () => 'different contents';
    second.document.version++;
    for (const old of oldRunLenses) await invoke(old);
    assert.equal(state.executed.length, 0, 'old Run controls cannot run changed code');
    await invoke(queuedDelete);
    assert.equal(second.edits.length, 1, 'a stale Delete cannot remove changed code');

    assert.deepEqual(names(editor(document('empty.jl', '')), 0), ['Add']);
    assert.deepEqual(names(editor(document('plain.txt', '# %% First', 'plaintext')), 0), []);
    assert.deepEqual(names(editor(document('pluto.jl', '### A Pluto.jl notebook ###\n# %% First')), 1), []);
    console.log('PASS: stable toolbar rows, mixed delimiters, decorations, precise click anchors, selection restoration, split documents and stale lens protection');

    const nested = editor(document('nested.jl', [
        'preamble()',
        '## Parent',
        'setup()',
        '# %%> A',
        'begin',
        '    a()',
        'end',
        '# %%> B',
        'b()',
        '# %%> C',
        'c()',
        '# %% Final',
        'last()'
    ].join('\n')), 4);
    window.visibleTextEditors.push(nested);
    state.visible(window.visibleTextEditors);
    await window.showTextDocument(nested.document, 4);
    nested.selection = cursor(8);
    assert.deepEqual(Array.from(nested.decorations[4], ({ renderOptions }) =>
        [renderOptions.after.contentText, Boolean(renderOptions.before)]),
        [['CELL 01', false], ['CELL 02', false], ['CELL 02.1', true], ['CELL 02.2', true],
            ['CELL 02.3', true], ['CELL 03', false]]);
    assert.deepEqual(names(nested, 1), ['Run', 'Run Above', 'Run Below']);
    assert.deepEqual(names(nested, 7), ['Run', 'Run Above', 'Run Below', 'Add', 'Delete']);
    assert.equal(state.context['juliaScriptCells.usePlanner'], true);
    state.delimiters = ['^##'];
    state.config({ affectsConfiguration: () => true });
    assert.deepEqual(names(nested, 1), ['Run', 'Run Above', 'Run Below']);
    assert.deepEqual(names(nested, 11), ['Run'], 'nested scripts recognize the canonical root and configured root');
    assert.deepEqual(names(second, 2), [], 'the same excluded canonical root remains ordinary text in a flat script');
    state.delimiters = undefined;
    state.config({ affectsConfiguration: () => true });
    assert.deepEqual(Array.from(state.foldingProvider.provideFoldingRanges(nested.document),
        ({ start, end }) => [start, end]), [[1, 10], [3, 6], [4, 5], [7, 8], [9, 10], [11, 12]]);
    assert.deepEqual(Array.from(state.foldingProvider.provideFoldingRanges(first.document),
        ({ start, end }) => [start, end]), [[0, 1], [2, 4], [5, 6]]);
    assert.equal(state.foldingProvider.provideFoldingRanges(document('plain.jl', 'begin\n    true\nend')), undefined);

    await invoke(actions(nested, 1)[0]);
    await invoke(actions(nested, 7)[1]);
    await invoke(actions(nested, 7)[2]);
    assert.deepEqual(state.executed.splice(0).map(item => item[2]), [2, 4, 8, 10, 4, 8, 10]);
    assert.equal(state.official.length, 0);
    assert.equal(nested.selection.active.line, 8);
    await state.registered['juliaScriptCells.runAndMove']();
    assert.deepEqual(state.executed.splice(0).map(item => item[2]), [8]);
    assert.equal(nested.selection.active.line, 9);
    await state.registered['juliaScriptCells.runAndMove']();
    assert.deepEqual(state.executed.splice(0).map(item => item[2]), [10]);
    assert.equal(nested.selection.active.line, 9);
    nested.selection = cursor(4);
    assert.deepEqual(names(nested, 3), ['Run', 'Run Below', 'Add', 'Delete']);
    await state.registered['juliaScriptCells.fold']();
    await state.registered['juliaScriptCells.unfold']();
    assert.deepEqual(state.folds, [['editor.fold', 3], ['editor.unfold', 3]]);

    nested.selection = cursor(8);
    await invoke(actions(nested, 7).at(-2));
    assert.deepEqual(nested.edits.at(-1), { position: new Position(9, 0), text: '# %%>\n\n' });
    nested.selection = cursor(8);
    await invoke(actions(nested, 7).at(-1));
    assert.deepEqual(nested.edits.at(-1), new Range(7, 0, 9, 0));
    nested.selection = cursor(2);
    await invoke(actions(nested, 1).at(-2));
    assert.deepEqual(nested.edits.at(-1), { position: new Position(11, 0), text: '# %%>\n\n' });
    nested.selection = cursor(2);
    await invoke(actions(nested, 1).at(-3));
    assert.deepEqual(nested.edits.at(-1), { position: new Position(11, 0), text: '# %%\n\n' });
    nested.selection = cursor(2);
    assert.equal(names(nested, 1).at(-1), 'Delete Group');
    const beforeCancel = nested.edits.length;
    await invoke(actions(nested, 1).at(-1));
    assert.match(state.warning, /3 child cells/);
    assert.equal(nested.edits.length, beforeCancel);
    state.confirmGroup = true;
    await invoke(actions(nested, 1).at(-1));
    assert.deepEqual(nested.edits.at(-1), new Range(1, 0, 11, 0));
    console.log('PASS: parent and child controls, hierarchy markers, native ranges, active-child boundaries and nested run scopes');

    const flatSource = '# %% First\n2 + 3\n# %% Last\n5 + 8' + '\n'.repeat(10);
    const flat = editor(document('results.jl', flatSource), 5);
    const flatSplit = editor(flat.document, 6);
    flatSplit.viewport = [new Range(0, 0, 1, 5)];
    window.visibleTextEditors.push(flat, flatSplit);
    state.visible(window.visibleTextEditors);
    await window.showTextDocument(flat.document, 5);
    let finishLast;
    const lastStarted = new Promise(started => {
        state.onRun = (_, { line }) => line === 1 ? { inline: '5', elapsedNs: 12_340_000 } : new Promise(resolve => {
            finishLast = resolve;
            started();
        });
    });
    const runBelow = invoke(actions(flat, 0)[1]);
    await lastStarted;
    assert.equal(names(flat, 2)[0], 'Running');
    await state.registered['juliaScriptCells.runAll']();
    await invoke(actions(flat, 2)[0]);
    assert.match(state.message, /already running/);
    assert.equal(state.executed.length, 2, 'a double click must not rerun the script');
    assert.equal(insets(flat).length, 0, 'a batch leaves its webviews unmounted while new Julia views are opening');
    await pause(180);
    assert.deepEqual(insets(flat).map(({ line }) => line), [1], 'a completed cell is visible while the later cell is still running');
    assert.match(insets(flat)[0].webview.html, />Elapsed 12\.34 ms<\/div>/);
    finishLast({ inline: '13', elapsedNs: 1_500_000_000 });
    await runBelow;
    assert.deepEqual(executed(), [['results.jl', 1], ['results.jl', 3]]);
    assert.deepEqual(insets(flatSplit).map(({ line }) => line), [1], 'the off-screen row defers its webview in this split');
    const firstMount = insets(flatSplit)[0];
    flatSplit.viewport = [new Range(2, 0, 3, 5)];
    state.viewport({ textEditor: flatSplit });
    assert.deepEqual(insets(flatSplit).map(({ line }) => line), [1, 3], 'the inset remains mounted when scrolling through its rows');
    flatSplit.viewport = [new Range(5, 0, 11, 0)];
    state.viewport({ textEditor: flatSplit });
    assert.deepEqual(insets(flatSplit).map(({ line }) => line), [3], 'scrolling past an inset releases it');
    assert.equal(firstMount.disposed, true);
    flatSplit.viewport = undefined;
    state.viewport({ textEditor: flatSplit });
    assert.notEqual(insets(flatSplit)[0], firstMount, 'returning to the first cell creates a new webview');
    for (const view of [flat, flatSplit]) {
        assert.deepEqual(insets(view).map(({ line }) => line), [1, 3], 'output follows adjacent and EOF source lines');
        assert.match(insets(view)[0].webview.html, />5<\/pre>/);
        assert.match(insets(view)[1].webview.html, />13<\/pre>/);
        assert.match(insets(view)[1].webview.html, />Elapsed 1\.50 s<\/div>/);
        const [result] = insets(view);
        assert.equal(result.options.enableScripts, true);
        assert.equal(result.options.enableForms, false);
        assert.deepEqual(result.options.localResourceRoots, []);
        assert.equal(result.webview.html.match(/script-src 'nonce-([^']+)'/)[1],
            result.webview.html.match(/<script nonce="([^"]+)">/)[1]);
    }
    const selectionBeforeScroll = flat.selection;
    const scroll = { type: 'scroll-editor', by: 'wrappedLine', lines: 3 };
    insets(flat)[0].webview.receive(scroll);
    assert.deepEqual(state.scroll, { to: 'down', by: 'wrappedLine', value: 3, revealCursor: false });
    assert.equal(flat.selection, selectionBeforeScroll, 'wheel forwarding keeps the selection');
    insets(flat)[0].webview.receive({ ...scroll, lines: -4 });
    assert.equal(state.scroll.to, 'up');
    insets(flat)[0].webview.receive({ ...scroll, lines: Number.NaN });
    assert.equal(state.scroll.value, 4, 'invalid webview messages cannot control the editor');
    insets(flatSplit)[0].webview.receive(scroll);
    assert.equal(flatSplit.revealed.start.line, 3, 'the inactive split scrolls without taking focus');
    assert.equal(flatSplit.revealType, api.TextEditorRevealType.AtTop);
    assert.equal(window.activeTextEditor, flat);
    const beforePlotLayout = insets(flat)[0];
    state.tabs({ opened: [{ input: { viewType: 'mainThreadWebview-jlplotpane' } }], changed: [], closed: [] });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(beforePlotLayout.disposed, true);
    assert.match(insets(flat)[0].webview.html, />5<\/pre>/, 'recent plot layout changes rebuild visible output content');
    await checkModeToggle(flat, flatSplit, flatSource);
    await checkBoundaryEdits();
    await checkIncrementalEdits();
    await checkEverydayEdits();
    await window.showTextDocument(flat.document, 5);
    const baseline = insets(flat)[0];
    flat.document.update(flatSource.replace('5 + 8', '5 + 9'));
    assert.deepEqual(insets(flat), [baseline], 'an edit to a later cell keeps the earlier result mounted');
    assert.deepEqual(insets(flatSplit).map(({ line }) => line), [1], 'split editors retain the same earlier result');
    flat.document.update(flatSource);
    assert.deepEqual(insets(flat).map(({ line }) => line), [1, 3], 'exact Undo restores the edited result');
    flat.document.update(flatSource.replace('# %% Last', '# Ordinary comment'));
    assert.equal(insets(flat).length, 0, 'removing a heading invalidates the result of a cell that expands into it');
    flat.document.update(flatSource);
    assert.deepEqual(insets(flat).map(({ line }) => line), [1, 3]);
    flat.document.update(flatSource.replace('2 + 3', '2 + 4'));
    assert.equal(insets(flat).length, 0, 'editing shared Julia source hides old outputs');
    assert.equal(insets(flatSplit).length, 0);
    flat.document.update(flatSource);
    assert.deepEqual(insets(flat).map(({ line }) => line), [1, 3], 'exact Undo restores matching outputs');

    state.onRun = () => ({ inline: '✓', stdout: 're-run\n& <tag>\n', elapsedNs: 3200 });
    const before = insets(flat)[0];
    await invoke(actions(flat, 0)[0]);
    assert.ok(before.disposed);
    const stdout = insets(flat).find(({ line }) => line === 1);
    assert.match(stdout.webview.html, /re-run\n&amp; &lt;tag&gt;<\/pre>/);
    assert.equal(stdout.height, 3);
    assert.match(stdout.webview.html, />Elapsed 3\.20 μs<\/div>/);
    assert.doesNotMatch(stdout.webview.html, /<button [^>]*aria-expanded/);
    assert.match(stdout.webview.html, /class="copy"/);
    stdout.webview.receive({ type: 'copy-output', text: 'ignore untrusted content' });
    assert.equal(state.copied, 're-run\n& <tag>');
    assert.match(insets(flat).find(({ line }) => line === 3).webview.html, />13<\/pre>/);
    executed();

    const temperatures = Array.from({ length: 11 }, (_, i) => `${i * 10} °C = ${i * 18 + 32}.0 °F`).join('\n');
    state.onRun = () => ({ stdout: temperatures, elapsedNs: 1000 });
    await invoke(actions(flat, 0)[0]);
    const full = insets(flat)[0];
    assert.equal(full.height, 12, 'eleven temperatures plus timing should fit without scrolling');
    assert.match(full.webview.html, /aria-expanded="true"/);
    full.webview.receive({ type: 'toggle-output' });
    const compact = insets(flat)[0];
    assert.equal(compact.height, 8);
    assert.match(compact.webview.html, /aria-expanded="false"/);
    assert.match(compact.webview.html, /100 °C = 212.0 °F/);
    assert.equal(insets(flatSplit)[0].height, 12, 'each split has its own output height');
    flat.viewport = [new Range(2, 0, 3, 5)];
    compact.webview.receive({ type: 'toggle-output' });
    assert.equal(insets(flat)[0].height, 12, 'the output header still works just above the first visible source line');
    flat.viewport = undefined;
    assert.deepEqual(executed(), [['results.jl', 1]], 'resizing output never reruns Julia');

    await window.showTextDocument(nested.document, 4);
    nested.selection = cursor(2);
    state.onRun = (_, { line }) => line === 8
        ? { inline: 'ERROR: UndefVarError', all: '\n```\nERROR: UndefVarError\nmessage\n```\n', stackframe: [], elapsedNs: 3140 }
        : { inline: `result-${line}` };
    await invoke(actions(nested, 1)[0]);
    assert.deepEqual(executed(), [['nested.jl', 2], ['nested.jl', 4], ['nested.jl', 8]], 'a scoped run stops at its failed cell');
    assert.deepEqual(insets(nested).map(({ line }) => line), [2, 6, 8], 'a root preamble and children have distinct anchors');
    assert.match(insets(nested)[2].webview.html, /ERROR: UndefVarError\nmessage<\/span><\/pre>/);
    assert.match(insets(nested)[2].webview.html, />Elapsed 3\.14 μs<\/div>/);
    assert.match(insets(nested)[2].webview.html, /vscode-errorForeground/);
    const nestedSource = nested.document.getText();
    nested.document.update(nestedSource.replace('b()', 'b(1)'));
    assert.deepEqual(insets(nested).map(({ line }) => line), [2, 6], 'editing a child preserves its parent preamble and older siblings');
    nested.document.update(nestedSource);
    assert.deepEqual(insets(nested).map(({ line }) => line), [2, 6, 8]);
    nested.selection = cursor(8);
    state.onRun = () => ({ inline: 'native plot', rich: true, elapsedNs: 720 });
    await invoke(actions(nested, 7)[0]);
    assert.deepEqual(insets(nested).map(({ line }) => line), [2, 6, 8]);
    assert.match(insets(nested)[2].webview.html, />Elapsed 720 ns<\/div>/);
    assert.doesNotMatch(insets(nested)[2].webview.html, /native plot|<pre/);
    state.onRun = () => ({ inline: '✓', elapsedNs: 960 });
    await invoke(actions(nested, 7)[0]);
    assert.doesNotMatch(insets(nested)[2].webview.html, /✓|<pre/);
    assert.match(insets(nested)[2].webview.html, />Elapsed 960 ns<\/div>/);

    await window.showTextDocument(flat.document, 5);
    let finish;
    state.onRun = () => new Promise(resolve => { finish = resolve; });
    const running = invoke(actions(flat, 0)[0]);
    await Promise.resolve();
    flat.document.update(flatSource.replace('2 + 3', '2 + 4'));
    flat.document.update(flatSource);
    finish({ inline: 'stale' });
    await running;
    assert.match(state.message, /script changed/);
    assert.deepEqual(insets(flat).map(({ line }) => line), [3], 'an edit followed by Undo cannot revive an in-flight run');

    state.delimiters = ['^##'];
    state.config({ affectsConfiguration: () => true });
    assert.equal(insets(flat).length, 0, 'delimiter reconfiguration invalidates prior anchors');
    state.delimiters = undefined;
    state.config({ affectsConfiguration: () => true });
    assert.equal(insets(flat).length, 0, 'old results remain cleared after a second delimiter change');

    const long = '42 # ' + 'word '.repeat(40);
    const wrapped = editor(document('wrapped.jl',
        ['# %% Short', '42', '# %% One blank', long, '', '# %% Two blanks', long, '', '',
            '# %% Compact', long, '# %% EOF', long, ''].join('\n')), 7);
    window.visibleTextEditors.push(wrapped);
    await window.showTextDocument(wrapped.document, 7);
    state.onRun = () => ({ inline: '42' });
    await invoke(actions(wrapped, 0)[1]);
    const wrappedInsets = () => insets(wrapped).map(({ line }) => line).sort((first, second) => first - second);
    const wrappedPreviews = () => wrapped.decorations.flat().filter(item => item.hoverMessage).map(item => item.range.start.line);
    assert.deepEqual(wrappedInsets(), [1, 3, 6, 10, 12], 'unwrapped source keeps native insets immediately after code');
    const notifyWrap = () => state.config({ affectsConfiguration: key => key === 'editor.wordWrap' });
    state.settings = { wordWrap: 'on' };
    notifyWrap();
    assert.deepEqual(wrappedInsets(), [7, 13], 'wrapped insets use a safe blank anchor');
    assert.deepEqual(wrappedPreviews(), [1, 4, 10], 'wrapping uses previews on a single interior blank or at end of code');
    state.settings = { wordWrap: 'wordWrapColumn', wordWrapColumn: 60 };
    notifyWrap();
    assert.deepEqual(wrappedInsets(), [1, 7, 13], 'short ASCII lines stay native in fixed column mode');
    assert.deepEqual(wrappedPreviews(), [4, 10]);
    state.settings = undefined;
    notifyWrap();
    assert.deepEqual(wrappedInsets(), [1, 3, 6, 10, 12], 'changing wrap settings repositions existing results');
    assert.deepEqual(wrappedPreviews(), []);

    const fallback = editor(document('fallback.jl', '# %% First\n2 + 3\n\n# %% Last\n5 + 8'), 7);
    window.visibleTextEditors.push(fallback);
    await window.showTextDocument(fallback.document, 7);
    state.disableInsets = true;
    state.onRun = (_, { line }) => line === 1
        ? { inline: '5', elapsedNs: 450_000 }
        : { inline: '13' };
    await invoke(actions(fallback, 0)[1]);
    assert.deepEqual(fallback.decorations.flat().filter(item => item.hoverMessage).map(item => [item.range.start.line, item.hoverMessage]),
        [[2, 'Elapsed 450.00 μs\n\n5'], [4, '13']], 'stable fallback uses a blank row when one exists and handles EOF');
    assert.equal(state.official.length, 0);
    console.log('PASS: per-cell flat and nested results, errors, stdout, no source edits, rich output, stale runs, Undo and stable fallback');
}
check().catch(error => { console.error(error); process.exitCode = 1; });
