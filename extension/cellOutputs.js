const { randomBytes } = require('node:crypto');

const previewLines = 7;
const autoExpandLines = 12;
const expandedLines = 24;

function outputLayout(editor, output) {
    let view = output.views.get(editor);
    if (!view) {
        view = { expanded: output.textRows <= autoExpandLines, wide: false, top: 0, left: 0 };
        output.views.set(editor, view);
    }
    const lines = Math.min(output.textRows, view.expanded ? expandedLines : previewLines);
    const header = Boolean(output.duration) || output.textRows > previewLines;
    const rows = lines + Number(header);
    return { view, rows: rows + Number(view.wide) };
}

function formatDuration(elapsedNs) {
    if (!Number.isFinite(elapsedNs) || elapsedNs < 0) return undefined;
    if (elapsedNs < 1e3) return `Elapsed ${Math.round(elapsedNs)} ns`;
    if (elapsedNs < 1e6) return `Elapsed ${(elapsedNs / 1e3).toFixed(2)} μs`;
    if (elapsedNs < 1e9) return `Elapsed ${(elapsedNs / 1e6).toFixed(2)} ms`;
    return `Elapsed ${(elapsedNs / 1e9).toFixed(2)} s`;
}

function outputText(result) {
    const error = Boolean(result.stackframe);
    const stdout = result.stdout?.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n').trimEnd();
    const inline = result.inline?.trim();
    const plain = result.all?.match(/^\s*```[^\n]*\n([\s\S]*?)\n```(?:\n|$)/)?.[1];
    // Julia returns a check mark for cells ending in `nothing` or a semicolon.
    const value = result.valueText ??
        (inline && inline !== '✓' && inline !== 'nothing' && !result.rich ? (plain || inline) : undefined);
    const errorText = error ? (value?.trim() || 'Julia reported an error. Check the Julia REPL for details.') : '';
    const text = (error ? [errorText, stdout] : [stdout, value]).filter(Boolean).join('\n');
    const duration = formatDuration(result.elapsedNs);
    return (text || duration) && { text, duration, error, errorText };
}

function setupOutput(view) {
    const vscode = acquireVsCodeApi();
    document.querySelector('[aria-expanded]')?.addEventListener('click', () => {
        vscode.postMessage({ type: 'toggle-output' });
    });
    document.querySelector('.copy')?.addEventListener('click', () => {
        vscode.postMessage({ type: 'copy-output' });
    });
    const main = document.querySelector('main');
    const result = document.querySelector('pre');
    if (result) {
        // Monaco can size the inset to the longest code line, beyond the visible split.
        // Keep controls and the scrollbar inside the part the user can actually see.
        new IntersectionObserver(([entry]) => {
            const { left, width } = entry.intersectionRect;
            if (width < 80) return;
            document.body.style.paddingLeft = Math.max(0, left) + 'px';
            document.body.style.width = width >= entry.boundingClientRect.width - 1 ? '' : Math.floor(width) + 'px';
        }, { threshold: Array.from({ length: 101 }, (_, i) => i / 100) }).observe(document.documentElement);
        let restored = false;
        new ResizeObserver(() => {
            if (!result.clientWidth || !main.clientHeight) return;
            if (!restored) {
                result.scrollTo(view.left, view.top);
                restored = true;
            }
            // A horizontal scrollbar can cover most of a one-line result in a narrow split.
            if (!view.wide && result.offsetHeight > result.clientHeight && result.scrollWidth > result.clientWidth) {
                view.wide = true;
                vscode.postMessage({ type: 'wide-output' });
            }
        }).observe(result);
        result.addEventListener('scroll', () => {
            vscode.postMessage({ type: 'position', top: result.scrollTop, left: result.scrollLeft });
        });
    }
    let remaining = 0;
    addEventListener('wheel', event => {
        // Alt/Option keeps vertical scrolling inside long output. Horizontal gestures stay native.
        if (event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ||
            Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        event.preventDefault();
        if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
            vscode.postMessage({ type: 'scroll-editor', lines: Math.sign(event.deltaY), by: 'page' });
            return;
        }
        // The webview may start at zero height until the editor positions it.
        const lineHeight = parseFloat(getComputedStyle(main).lineHeight) || 16;
        remaining += event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY : event.deltaY / lineHeight;
        const lines = Math.trunc(remaining);
        remaining -= lines;
        if (lines) vscode.postMessage({ type: 'scroll-editor', lines, by: 'wrappedLine' });
    }, { passive: false });
}

function insetContent(output, layout) {
    const escape = text => text.replace(/[&<>]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[character]));
    const text = output.error ? `<span class="error">${escape(output.errorText)}</span>${escape(output.text.slice(output.errorText.length))}` : escape(output.text);
    const nonce = randomBytes(16).toString('base64');
    const border = output.error ? 'var(--vscode-errorForeground)' :
        'var(--vscode-juliaScriptCells-outputBorder, var(--vscode-focusBorder))';
    const timing = output.duration ? `<div class="duration">${output.duration}</div>` : '';
    let toggle = '';
    if (output.textRows > previewLines) {
        const action = layout.view.expanded ? 'Collapse' : 'Expand';
        toggle = `<button type="button" aria-expanded="${layout.view.expanded}" aria-controls="result">${action} · ${output.textRows} lines</button>`;
    }
    const copy = text ? '<button type="button" class="copy" title="Copy the entire displayed result">Copy</button>' : '';
    const header = timing || toggle ? `<header>${timing}${toggle}${copy}</header>` : '';
    const result = text ? `<pre id="result" tabindex="0" aria-label="Cell result">${text}</pre>` : '';
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
html,body{height:100%;margin:0;overflow:hidden}
main{box-sizing:border-box;height:100%;display:flex;flex-direction:column;margin:0 1.6em 0 ${output.child ? '1.3em' : '0'};
font:var(--vscode-editor-font-size, 13px)/calc(100vh / ${layout.rows}) var(--vscode-editor-font-family, monospace);
color:var(--vscode-editor-foreground);
background:var(--vscode-juliaScriptCells-outputBackground, var(--vscode-editorWidget-background));
border-left:2px solid ${border}}
.error{color:var(--vscode-errorForeground)}
header{display:flex;align-items:center;gap:0.5em;flex:none;padding:0 0.6em;white-space:nowrap;
font-family:var(--vscode-font-family);font-size:min(12px,var(--vscode-editor-font-size,13px))}
.duration{overflow:hidden;text-overflow:ellipsis;color:var(--vscode-juliaScriptCells-outputTimingForeground, var(--vscode-descriptionForeground));font-variant-numeric:tabular-nums}
button{border:0;border-radius:4px;padding:0 0.4em;background:transparent;color:var(--vscode-textLink-foreground);
font:inherit;cursor:pointer}
.copy{margin-left:auto;color:var(--vscode-juliaScriptCells-outputTimingForeground, var(--vscode-descriptionForeground))}
main:not(:hover,:focus-within) .copy{opacity:0}
button:hover{background:var(--vscode-toolbar-hoverBackground)}
button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
pre{flex:auto;min-height:0;margin:0;padding:0 0.6em;overflow:auto;font:inherit;scrollbar-color:auto}
/* Use a non-overlay scrollbar even when macOS hides the system scrollbar. */
pre::-webkit-scrollbar{width:13px;height:10px}
pre::-webkit-scrollbar-track{background:var(--vscode-editor-background)}
pre::-webkit-scrollbar-thumb{background-color:color-mix(in srgb, var(--vscode-editor-foreground) 42%, transparent);border:2px solid transparent;
background-clip:padding-box;border-radius:8px;min-height:24px}
pre::-webkit-scrollbar-thumb:hover{background-color:var(--vscode-scrollbarSlider-hoverBackground)}
pre::-webkit-scrollbar-thumb:active{background-color:var(--vscode-scrollbarSlider-activeBackground)}
</style></head><body><main aria-label="Julia cell output">${header}${result}</main>
<script nonce="${nonce}">(${setupOutput.toString()})(${JSON.stringify(layout.view)})</script></body></html>`;
}

function lastContentLine(document, start, end) {
    let line = end - 1;
    while (line > start && document.lineAt(line).isEmptyOrWhitespace) line--;
    return line;
}

function insetLine(document, output, wordWrap, wordWrapColumn) {
    if (wordWrap === 'off') return output.anchor;

    const blank = output.anchor + 1;
    if (blank < output.end) {
        // Monaco treats a zone after an empty line as visible if the next line is visible.
        // Keep the zone away from a fold's boundary at the next heading.
        if (blank + 1 < output.end || output.end === document.lineCount || document.lineAt(blank).text.length > 0) {
            return blank;
        }
        return undefined;
    }

    // Window-based wrapping depends on editor width, which the extension API cannot read.
    // In fixed-column mode, keep native insets on plain lines well below the wrap column.
    const text = document.lineAt(output.anchor).text;
    if (wordWrap === 'wordWrapColumn' && text.length * 2 <= wordWrapColumn && /^[ -~]+$/.test(text)) {
        return output.anchor;
    }
    return undefined;
}

function createCellOutputs(vscode, context, fingerprintOf, isVisible) {
    const { window, Range, ThemeColor } = vscode;
    let snapshots = new WeakMap();
    const views = new Map();
    let useInsets = typeof window.createWebviewTextEditorInset === 'function';
    let layoutRefresh;
    const fallback = window.createTextEditorDecorationType({
        after: { margin: '0 0 0 1.2em', color: new ThemeColor('editor.foreground') }
    });

    function isInViewport(editor, output, mountedAnchor) {
        const ranges = editor.visibleRanges;
        const top = ranges[0]?.start.line;
        // Monaco reports source lines only. An inset can still be on-screen just above the first reported line.
        if (mountedAnchor < top && mountedAnchor + outputLayout(editor, output).rows >= top) return true;
        return ranges.some(range => range.start.line <= output.anchor && output.anchor <= range.end.line);
    }

    function insetPlacement(editor) {
        const settings = vscode.workspace.getConfiguration('editor', editor.document);
        const wrap = settings.get('wordWrap', 'off');
        const column = settings.get('wordWrapColumn', 80);
        return output => insetLine(editor.document, output, wrap, column);
    }

    function scrollEditor(editor, message) {
        if (message?.type !== 'scroll-editor' || !Number.isSafeInteger(message.lines) || message.lines === 0 ||
            !['page', 'wrappedLine'].includes(message.by)) return;
        const value = Math.min(Math.abs(message.lines), 120);
        if (window.activeTextEditor === editor) {
            void Promise.resolve(vscode.commands.executeCommand('editorScroll', {
                to: message.lines < 0 ? 'up' : 'down', by: message.by, value, revealCursor: false
            })).catch(() => {});
        } else {
            // The editorScroll command targets the active editor. Keep other splits unfocused.
            const viewport = editor.visibleRanges;
            if (!viewport.length) return;
            const top = viewport[0].start.line;
            const step = message.by === 'page' ? Math.max(1, viewport.at(-1).end.line - top) : 1;
            const next = Math.max(0, Math.min(editor.document.lineCount - 1, top + Math.sign(message.lines) * value * step));
            if (next !== top) editor.revealRange(new Range(next, 0, next, 0), vscode.TextEditorRevealType.AtTop);
        }
    }

    function render(editor, rebuild = false, resizingCell) {
        const current = isVisible() ? snapshots.get(editor.document)?.current.outputs : undefined;
        const insets = views.get(editor) ?? new Map();
        const placement = current?.size && useInsets ? insetPlacement(editor) : undefined;
        for (const [cell, shown] of insets) {
            if (!rebuild && current?.get(cell) === shown.output && isInViewport(editor, shown.output, shown.line) &&
                placement?.(shown.output) === shown.line) continue;
            insets.delete(cell);
            shown.inset.dispose();
        }
        const alternatives = [];
        for (const [cell, output] of current ?? []) {
            if (insets.has(cell)) continue;
            const anchor = useInsets ? placement?.(output) : undefined;
            if (anchor !== undefined) {
                // Insets created before their source enters the viewport can remain blank in VS Code.
                // A clicked header can be visible while its source line is just above the viewport.
                if (cell !== resizingCell && !isInViewport(editor, output)) continue;
                try {
                    const layout = outputLayout(editor, output);
                    const inset = window.createWebviewTextEditorInset(editor, anchor, layout.rows, {
                        enableScripts: true, enableForms: false, localResourceRoots: []
                    });
                    insets.set(cell, { inset, output, line: anchor });
                    const listener = inset.webview.onDidReceiveMessage(message => {
                        if (insets.get(cell)?.inset !== inset) return;
                        if (message?.type === 'copy-output') {
                            void vscode.env.clipboard.writeText(output.text).then(
                                () => window.setStatusBarMessage('Julia result copied.', 1800),
                                () => window.setStatusBarMessage('Could not copy the Julia result.', 3000));
                            return;
                        }
                        const view = layout.view;
                        if (message?.type === 'position' && Number.isFinite(message.top) && Number.isFinite(message.left)) {
                            view.top = message.top;
                            view.left = message.left;
                            return;
                        }
                        const toggle = message?.type === 'toggle-output' && output.textRows > previewLines;
                        if (toggle || (message?.type === 'wide-output' && !view.wide)) {
                            // Inset height is fixed at creation. Replace only this editor's result.
                            if (toggle) view.expanded = !view.expanded;
                            else view.wide = true;
                            insets.delete(cell);
                            inset.dispose();
                            render(editor, false, cell);
                            return;
                        }
                        scrollEditor(editor, message);
                    });
                    inset.onDidDispose(() => {
                        listener.dispose();
                        if (insets.get(cell)?.inset === inset) insets.delete(cell);
                    });
                    inset.webview.html = insetContent(output, layout);
                    continue;
                } catch {
                    // VS Code ships this API but does not expose it to every extension by default.
                    useInsets = false;
                }
            }
            const next = output.anchor + 1;
            const line = editor.document.lineAt(next < output.end ? next : output.anchor);
            const preview = output.text.split('\n')[0];
            const omitted = preview.length > 140 || preview !== output.text;
            const summary = [output.duration, preview.slice(0, 140)].filter(Boolean).join('  ·  ');
            alternatives.push({
                range: new Range(line.range.end, line.range.end),
                hoverMessage: [output.duration, output.text].filter(Boolean).join('\n\n'),
                renderOptions: { after: {
                    contentText: `↳ ${summary}${omitted ? ' …' : ''}`,
                    color: new ThemeColor(output.error ? 'errorForeground' : 'editor.foreground')
                } }
            });
        }
        views.set(editor, insets);
        editor.setDecorations(fallback, alternatives);
    }

    function refresh(document) {
        window.visibleTextEditors.filter(editor => editor.document === document).forEach(editor => render(editor));
    }

    function disposeEditor(editor) {
        const insets = views.get(editor);
        views.delete(editor);
        for (const { inset } of insets.values()) inset.dispose();
    }

    function visible(editors) {
        for (const editor of views.keys()) {
            if (!editors.includes(editor)) disposeEditor(editor);
        }
        editors.forEach(editor => render(editor));
    }

    function viewport(editor) {
        const current = isVisible() ? snapshots.get(editor.document)?.current.outputs : undefined;
        if (!useInsets || !current?.size || !window.visibleTextEditors.includes(editor)) return;
        const attached = views.get(editor);
        const placement = insetPlacement(editor);
        for (const [cell, output] of current) {
            const shouldMount = placement(output) !== undefined && isInViewport(editor, output, attached?.get(cell)?.line);
            if (Boolean(attached?.has(cell)) !== shouldMount) {
                render(editor);
                return;
            }
        }
    }

    function plotLayoutChanged() {
        if (!useInsets) return;
        clearTimeout(layoutRefresh);
        layoutRefresh = setTimeout(() => {
            layoutRefresh = undefined;
            for (const editor of window.visibleTextEditors) {
                if (views.get(editor)?.size) render(editor, true);
            }
        }, 120);
    }

    function changed(document, earliestLine, index) {
        const history = snapshots.get(document);
        if (!history) return;
        const fingerprint = index && fingerprintOf(document, index);
        if (history.current.fingerprint !== fingerprint) {
            const exact = history.runs.get(fingerprint);
            const outputs = exact ?? new Map();
            if (!exact && index) {
                for (const cell of index.cells) {
                    if (cell.start > earliestLine) break;
                    const output = history.current.outputs.get(cell.start);
                    if (!output || cell.parentStart !== output.parentStart || cell.explicit !== output.explicit) continue;
                    if (cell.ownEnd <= earliestLine && cell.ownEnd === output.end) {
                        outputs.set(cell.start, output);
                    } else if (lastContentLine(document, cell.start, cell.ownEnd) === output.anchor &&
                        document.getText(new Range(cell.start, 0, output.anchor, document.lineAt(output.anchor).text.length)) === output.source) {
                        // Appending a heading at EOF changes the range but not the code that ran.
                        outputs.set(cell.start, { ...output, end: cell.ownEnd });
                    }
                }
            }
            history.current = { fingerprint, outputs };
        }
        if (isVisible()) refresh(document);
    }

    function invalidate() {
        snapshots = new WeakMap();
        visible(window.visibleTextEditors);
    }

    function forRun(document, fingerprint, cells) {
        let history = snapshots.get(document);
        if (!history) {
            history = { current: { fingerprint, outputs: new Map() }, runs: new Map() };
            snapshots.set(document, history);
        }
        const snapshot = history.current;
        const { outputs } = snapshot;
        const version = document.version;
        const cellsByStart = new Map(cells.map(cell => [cell.start, cell]));
        const fresh = new Map();
        let publication;
        let finishDelay;
        let hasPlot = false;
        function publish() {
            publication = undefined;
            hasPlot = false;
            if (document.version !== version || snapshots.get(document)?.current !== snapshot) return;
            for (const [cell, output] of fresh) outputs.set(cell, output);
            fresh.clear();
            refresh(document);
        }
        return {
            clear(ranges) {
                // Remember execution snapshots for exact Undo without evicting them on each edit.
                history.runs.delete(fingerprint);
                history.runs.set(fingerprint, outputs);
                if (history.runs.size > 6) history.runs.delete(history.runs.keys().next().value);
                for (const range of ranges) outputs.delete(range.cellStart);
                refresh(document);
            },
            show(cell, result) {
                const output = outputText(result);
                if (!output) return;
                const anchor = lastContentLine(document, cell.start, cell.end);
                const source = document.getText(new Range(cell.cellStart, 0, anchor, document.lineAt(anchor).text.length));
                const { parentStart, explicit } = cellsByStart.get(cell.cellStart);
                const textRows = output.text ? output.text.split('\n').length : 0;
                fresh.set(cell.cellStart, { ...output, textRows, source, views: new WeakMap(),
                    anchor, child: cell.child, end: cell.end, parentStart, explicit });
                if (publication || (useInsets && window.visibleTextEditors.some(editor => editor.document === document))) {
                    // Coalesce intermediate results while a group runs or a plot pane is opening.
                    hasPlot ||= result.rich;
                    publication ??= new Promise(resolve => {
                        const timer = setTimeout(resolve, 160);
                        finishDelay = () => { clearTimeout(timer); resolve(); };
                    }).then(publish);
                } else {
                    publish();
                }
            },
            settle() {
                // Never hold the shared Julia queue for an ordinary result's batch timer.
                if (publication && !hasPlot && !layoutRefresh) finishDelay();
                return publication;
            }
        };
    }

    context.subscriptions.push(fallback, { dispose() {
        clearTimeout(layoutRefresh);
        views.forEach((_, editor) => disposeEditor(editor));
    } });
    return { forRun, changed, hasHistory: document => snapshots.has(document), invalidate, visible, viewport, plotLayoutChanged };
}

module.exports = { createCellOutputs };
