const { randomUUID } = require('node:crypto');
const { executeWithOutput } = require('./cellCapture');
const { queueExecution } = require('./cellExecution');
const { createVariables } = require('./positronVariables');

// Variables, Plots and Console share one session and the existing Julia REPL.
function createPositronPlots(vscode, context) {
    if (!vscode.env?.appName?.includes('Positron')) return;
    let positron;
    try {
        positron = require('positron');
    } catch {
        return;
    }
    const { runtime } = positron;
    if (!runtime?.registerLanguageRuntimeManager || !runtime.startLanguageRuntime) return;

    const discovery = new vscode.EventEmitter();
    const version = context.extension.packageJSON.version;
    const runtimeId = randomUUID();
    let registered = false;
    let session;
    const variables = createVariables(vscode, context, julia => plots.connect(julia));
    const enabled = key => vscode.workspace?.getConfiguration('juliaScriptCells').get(key, true);
    if (vscode.workspace?.onDidChangeConfiguration) {
        context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('juliaScriptCells.usePositronVariables') && !enabled('usePositronVariables')) {
                variables.reset();
            }
        }));
    }
    const plots = {
        get variables() { return enabled('usePositronVariables') ? variables : undefined; },
        get format() {
            if (enabled('usePositronPlots') === false) return '';
            return vscode.extensions.getExtension('ms-toolsai.jupyter-renderers') ? 'plotly' : 'static';
        },
        warn(error, restored) {
            console.warn('Julia Script Cells: Positron plot display failed', error);
            void vscode.window.showWarningMessage(restored
                ? 'Positron Plots was unavailable. The figure was sent to Julia Plots.'
                : 'A Julia figure could not be displayed. Turn off Julia Script Cells: Use Positron Plots to use Julia Plots.');
        },
        async connect(julia) {
            if (!registered) {
                const executable = await julia.getJuliaExecutable();
                const manager = {
                    async *discoverAllRuntimes() {},
                    async recommendedWorkspaceRuntime() {},
                    onDidDiscoverRuntime: discovery.event,
                    async createSession(info, metadata) {
                        if (metadata.sessionMode !== 'console' || session) {
                            throw new Error('Julia Script Cells shares a single Julia REPL. Use the existing console for this script.');
                        }
                        session = createSession(vscode, positron, info, metadata, julia, plots, variables, current => {
                            if (session === current) session = undefined;
                        });
                        return session;
                    }
                };
                context.subscriptions.push(discovery, runtime.registerLanguageRuntimeManager('julia', manager));
                discovery.fire({
                    runtimeId, runtimePath: executable.command, runtimeName: 'Julia Script Cells',
                    runtimeShortName: 'Julia REPL', runtimeVersion: version, runtimeSource: 'Julia extension',
                    languageName: 'Julia', languageId: 'julia', languageVersion: String(executable.version),
                    startupBehavior: 'manual', sessionLocation: 'browser'
                });
                registered = true;
            }
            if (!session) await runtime.startLanguageRuntime(runtimeId, 'Julia Script Cells', undefined,
                { activate: Boolean(plots.variables) });
        },
        async open(julia, code) {
            await plots.connect(julia);
            return session.begin(code);
        },
        beginCell(code) {
            if (plots.variables && session) return session.begin(code);
        }
    };
    return plots;
}

// The notebook renderer otherwise allocates 450px even in a half-height sidebar.
function fitPlotly(data, size) {
    if (!size?.width || !size.height || !data?.layout) return;
    const layout = data.layout;
    if (layout.height == null && size.height < 485) layout.height = Math.max(190, size.height - 36);
    // Positron reports a minimum render width of 400 even for a narrower sidebar.
    if (size.width <= 400 && typeof layout.title === 'string' && layout.title) {
        layout.title = { text: layout.title, x: 0.5, xanchor: 'center', font: { size: 13 } };
    }
}

function createSession(vscode, positron, runtimeMetadata, metadata, julia, plots, variables, onClose) {
    const messages = new vscode.EventEmitter();
    const states = new vscode.EventEmitter();
    const exits = new vscode.EventEmitter();
    const usage = new vscode.EventEmitter();
    const dyn = { inputPrompt: 'julia>', continuationPrompt: '      ', sessionName: runtimeMetadata.runtimeName };
    let closed = false;
    let count = 0;
    const session = {
        runtimeMetadata, metadata,
        onDidReceiveRuntimeMessage: messages.event,
        onDidChangeRuntimeState: states.event,
        onDidEndSession: exits.event,
        onDidUpdateResourceUsage: usage.event,
        updateSessionName(name) { dyn.sessionName = name; },
        async getDynState() { return dyn; },
        async start() {
            session.runtimeInfo = {
                banner: 'Julia Script Cells shares the Julia REPL in the Terminal.',
                language_version: runtimeMetadata.languageVersion, implementation_version: runtimeMetadata.runtimeVersion
            };
            states.fire('ready');
            return session.runtimeInfo;
        },
        async listClients(type) { return variables.listClients(type); },
        async createClient(id, type) {
            if (variables.add(id, type, messages)) return;
            messages.fire({ id: randomUUID(), parent_id: '', type: 'comm_closed', comm_id: id,
                when: new Date().toISOString(), data: {} });
        },
        removeClient(id) { variables.remove(id); },
        sendClientMessage(id, parent, message) { return variables.handle(id, parent, message); },
        async isCodeFragmentComplete() { return 'unknown'; },
        begin(code, parent_id = randomUUID(), silent = false) {
            if (closed) throw new Error('The Julia session has closed.');
            function emit(type, fields) {
                messages.fire({ id: randomUUID(), parent_id, type, when: new Date().toISOString(), ...fields });
            }
            states.fire('busy');
            emit('state', { state: 'busy' });
            if (!silent) emit('input', { code, execution_count: ++count });
            return {
                emit,
                write(result) {
                    if (result.stdout) emit('stream', { name: 'stdout', text: result.stdout });
                    if (result.stackframe) {
                        emit('error', { name: 'Julia', message: result.inline || 'Julia execution failed.', traceback: [] });
                    } else if (result.valueText) {
                        emit('result', { data: { 'text/plain': result.valueText } });
                    }
                },
                async show(mime, data) {
                    const web = mime.startsWith('image/') ? {} : { output_location: 'plot', resource_roots: [] };
                    if (web.output_location) {
                        const settings = await positron.window.getPlotsRenderSettings?.().catch(() => undefined);
                        fitPlotly(data, settings?.size);
                    }
                    emit('output', { data: { [mime]: data }, ...web });
                },
                finish() {
                    if (closed) return;
                    emit('state', { state: 'idle' });
                    states.fire('idle');
                }
            };
        },
        // Positron also exposes this session in Console. Its prompt and the
        // plot toolbar's Run Code Again action must use the same variables.
        execute(code, id, mode) {
            const silent = mode === 'silent';
            const interactive = mode === 'interactive' || mode === 'unprocessed';
            const editor = vscode.window.activeTextEditor;
            void queueExecution(async () => {
                if (closed) return;
                const output = session.begin(code, id, silent);
                try {
                    const result = await executeWithOutput(julia, code, {
                        filename: 'REPL', line: 0, column: 0, softscope: true, mod: variables.module,
                        showErrorInREPL: false, showCodeInREPL: false
                    }, { variables: plots.variables, format: plots.format, warn: plots.warn, open: () => ({ show: output.show }) });
                    if (!result) throw new Error('No response from the Julia REPL.');
                    output.write(result);
                } catch (error) {
                    output.emit('error', { name: 'Julia', message: error.message, traceback: [] });
                } finally {
                    output.finish();
                    // executeInREPL reveals Terminal even when the user submitted from Console.
                    if (interactive && !closed && editor === vscode.window.activeTextEditor) {
                        await vscode.commands.executeCommand('workbench.panel.positronConsole.focus');
                    }
                }
            });
        },
        interrupt() { return vscode.commands.executeCommand('language-julia.interrupt'); },
        async restart() {
            await vscode.commands.executeCommand('language-julia.restartREPL');
            variables.reset();
            states.fire('ready');
        },
        async shutdown(reason = 'shutdown') {
            if (closed) return;
            closed = true;
            variables.close();
            onClose(session);
            states.fire('exited');
            exits.fire({ runtime_name: runtimeMetadata.runtimeName, session_name: dyn.sessionName,
                exit_code: 0, reason, message: 'Disconnected from the Julia REPL.' });
        },
        forceQuit() { return session.shutdown('forcedQuit'); },
        dispose() {
            void session.shutdown();
            for (const emitter of [messages, states, exits, usage]) emitter.dispose();
        }
    };
    return session;
}

module.exports = { createPositronPlots };
