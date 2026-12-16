const { randomBytes } = require('node:crypto');

const previewLines = 7;
const autoExpandLines = 12;
const expandedLines = 24;

function outputLayout(editor, output) {
    const expanded = output.expanded.get(editor) ?? (output.textRows <= autoExpandLines);
    const lines = Math.min(output.textRows, expanded ? expandedLines : previewLines);
    const header = Boolean(output.duration) || output.textRows > previewLines;
    return { expanded, rows: lines + Number(header) };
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
    const stdout = result.stdout?.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trimEnd();
    const inline = result.inline?.trim();
    const plain = result.all?.match(/^\s*```[^\n]*\n([\s\S]*?)\n```(?:\n|$)/)?.[1];
    // Julia returns a check mark for cells ending in `nothing` or a semicolon.
    const value = result.valueText ??
        (inline && inline !== '✓' && inline !== 'nothing' && !result.rich ? (plain || inline) : undefined);
    const text = [stdout, value].filter(Boolean).join('\n');
    const duration = formatDuration(result.elapsedNs);
    return (text || duration) && { text, duration, error };
}

function setupOutput() {
    const vscode = acquireVsCodeApi();
    document.querySelector('button')?.addEventListener('click', () => {
        vscode.postMessage({ type: 'toggle-output' });
    });
    const main = document.querySelector('main');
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
    const text = output.text.replace(/[&<>]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[character]));
    const nonce = randomBytes(16).toString('base64');
    const color = output.error ? 'errorForeground' : 'focusBorder';
    const timing = output.duration ? `<div class="duration">${output.duration}</div>` : '';
    let toggle = '';
    if (output.textRows > previewLines) {
        const action = layout.expanded ? 'Collapse' : 'Expand';
        toggle = `<button type="button" aria-expanded="${layout.expanded}" aria-controls="result">${action} · ${output.textRows} lines</button>`;
    }
    const header = timing || toggle ? `<header>${timing}${toggle}</header>` : '';
    const result = text ? `<pre id="result" tabindex="0">${text}</pre>` : '';
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
html,body{height:100%;margin:0;overflow:hidden}
main{box-sizing:border-box;height:100%;display:flex;flex-direction:column;margin:0 ${output.child ? '1.6em' : '0'};
font:var(--vscode-editor-font-size, 13px)/1.25 var(--vscode-editor-font-family, monospace);
color:var(--vscode-${output.error ? 'errorForeground' : 'editor-foreground'});
background:var(--vscode-editorWidget-background);border-left:2px solid var(--vscode-${color})}
header{display:flex;align-items:center;gap:0.8em;flex:none;padding:0 0.6em;white-space:nowrap}
.duration{overflow:hidden;text-overflow:ellipsis;color:var(--vscode-descriptionForeground);font-variant-numeric:tabular-nums}
button{border:0;border-radius:4px;padding:0 0.4em;background:transparent;color:var(--vscode-textLink-foreground);
font:inherit;font-family:var(--vscode-font-family);cursor:pointer}
button:hover{background:var(--vscode-toolbar-hoverBackground)}
button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
pre{flex:auto;min-height:0;margin:0;padding:0 0.6em;overflow:auto;font:inherit}
main:has(button){line-height:calc(100vh / ${layout.rows})}
/* Use a non-overlay scrollbar even when macOS hides the system scrollbar. */
header:has(button) + pre{scrollbar-color:auto}
pre::-webkit-scrollbar{width:13px;height:10px}
pre::-webkit-scrollbar-track{background:var(--vscode-editor-background)}
pre::-webkit-scrollbar-thumb{background:var(--vscode-scrollbarSlider-background);border:2px solid transparent;
background-clip:padding-box;border-radius:8px;min-height:24px}
pre::-webkit-scrollbar-thumb:hover{background-color:var(--vscode-scrollbarSlider-hoverBackground)}
pre::-webkit-scrollbar-thumb:active{background-color:var(--vscode-scrollbarSlider-activeBackground)}
</style></head><body><main aria-label="Julia cell output">${header}${result}</main>
<script nonce="${nonce}">(${setupOutput.toString()})()</script></body></html>`;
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
                        if (message?.type === 'toggle-output' && output.textRows > previewLines) {
                            // Inset height is fixed at creation. Replace only this editor's result.
                            output.expanded.set(editor, !layout.expanded);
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
                    if (cell.start >= earliestLine) break;
                    const output = history.current.outputs.get(cell.start);
                    if (output && cell.ownEnd <= earliestLine && cell.ownEnd === output.end &&
                        cell.parentStart === output.parentStart && cell.explicit === output.explicit) {
                        outputs.set(cell.start, output);
                    }
                }
            }
            history.current = { fingerprint, outputs };
        }
        refresh(document);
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
        function publish() {
            publication = undefined;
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
                let anchor = cell.end - 1;
                while (anchor > cell.start && document.lineAt(anchor).isEmptyOrWhitespace) anchor--;
                const { parentStart, explicit } = cellsByStart.get(cell.cellStart);
                const textRows = output.text ? output.text.split('\n').length : 0;
                fresh.set(cell.cellStart, { ...output, textRows, expanded: new WeakMap(),
                    anchor, child: cell.child, end: cell.end, parentStart, explicit });
                if (useInsets && window.visibleTextEditors.some(editor => editor.document === document)) {
                    // Mount results while other cells run, allowing any new Julia views to finish opening first.
                    publication ??= new Promise(resolve => setTimeout(resolve, 160)).then(publish);
                } else {
                    publish();
                }
            },
            async settle() {
                await publication;
            }
        };
    }

    context.subscriptions.push(fallback, { dispose() {
        clearTimeout(layoutRefresh);
        views.forEach((_, editor) => disposeEditor(editor));
    } });
    return { forRun, changed, invalidate, visible, viewport, plotLayoutChanged };
}

module.exports = { createCellOutputs };
