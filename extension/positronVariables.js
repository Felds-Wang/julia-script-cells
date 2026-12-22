const { randomUUID } = require('node:crypto');
const { inspectWorkspace } = require('./cellCapture');
const { queueExecution } = require('./cellExecution');

const { createExplorers } = require('./dataExplorer');

const channel = 'positron.variables';

function formatRow({ fingerprint, ...row }, updated_time = 0) {
    return { ...row, updated_time, has_viewer: row.kind === 'table' };
}

function createVariables(vscode, context, connect) {
    const clients = new Map();
    const explorers = createExplorers(inspect);
    const expanded = new Map();
    let rows = new Map();
    let revision = 0;
    let latest = 0;
    let terminal;
    let julia;
    let mod = 'Main';
    let warned = false;

    function send(id, data, parent_id = '') {
        clients.get(id)?.fire({ id: randomUUID(), type: 'comm_data', comm_id: id,
            parent_id, when: new Date().toISOString(), data: { jsonrpc: '2.0', ...data } });
    }

    function list() {
        return { variables: Array.from(rows.values(), value => value.row), length: rows.size, version: revision };
    }

    function reset() {
        explorers.reset();
        julia = undefined;
        mod = 'Main';
        terminal = undefined;
        latest = 0;
        rows.clear();
        expanded.clear();
        ++revision;
        for (const id of clients.keys()) send(id, { method: 'refresh', params: list() });
    }

    if (vscode.window.onDidCloseTerminal) {
        context.subscriptions.push(vscode.window.onDidCloseTerminal(closed => {
            if (closed === terminal) reset();
        }));
    }

    // Julia's executeInREPL always reveals Terminal. Return to Console without
    // taking keyboard focus away from the script or the Variables filter.
    async function showConsole() {
        if (terminal && terminal === vscode.window.activeTerminal) {
            await vscode.commands.executeCommand('workbench.panel.positronConsole.focus', { preserveFocus: true });
        }
    }

    async function inspect(query) {
        const result = await inspectWorkspace(julia, mod, query);
        await showConsole();
        return result;
    }

    // Positron requests children again when an expanded row changes. Keep a
    // small working set so Run All never queues a REPL call per open row.
    function remember(path, children) {
        const key = JSON.stringify(path);
        expanded.delete(key);
        if (children) expanded.set(key, { path, children });
        if (expanded.size > 12) expanded.delete(expanded.keys().next().value);
    }

    function update(watch, snapshot, notify = true) {
        explorers.refresh(snapshot.tables);
        const next = new Map();
        const assigned = [];
        const changedBranches = new Set();
        latest = Date.now();
        for (const [index, path] of watch.entries()) {
            const children = snapshot.branches[index];
            const previous = expanded.get(JSON.stringify(path));
            if (JSON.stringify(children) !== JSON.stringify(previous?.children)) changedBranches.add(path[0]);
            remember(path, children);
        }
        for (const item of snapshot.rows) {
            const key = item.access_key;
            const before = rows.get(key);
            const signature = JSON.stringify(item);
            if (before?.signature === signature && !changedBranches.has(key)) {
                next.set(key, before);
            } else {
                const row = formatRow(item, latest);
                assigned.push(row);
                next.set(key, { row, signature });
            }
        }
        const removed = [...rows.keys()].filter(key => !next.has(key));
        rows = next;
        if (!assigned.length && !removed.length) return;
        ++revision;
        if (notify) {
            const params = { assigned, unevaluated: [], removed, version: revision };
            for (const id of clients.keys()) send(id, { method: 'update', params });
        }
    }

    async function request(id, method, params = {}) {
        if (method === 'list') {
            // Session startup also requests a list. Reuse the just-captured snapshot.
            if (julia && Date.now() - latest > 500) {
                await queueExecution(async () => {
                    if (!julia || !clients.has(id) || Date.now() - latest <= 500) return;
                    const watch = variables.watch();
                    update(watch, await inspect({ watch, tables: explorers.queries() }), false);
                });
            }
            return list();
        }
        if (method === 'delete' || method === 'clear') {
            throw new Error('Julia does not support safe removal of live bindings. Restart the Julia REPL for a clean workspace.');
        }
        const path = params.path;
        if (!Array.isArray(path) || !path.length || path.length > 32 ||
            !path.every(key => typeof key === 'string') || !rows.has(path[0])) {
            throw new Error('This Julia variable is no longer available. Refresh Variables.');
        }
        const key = JSON.stringify(path);
        if (method === 'view') return explorers.open(path, clients.get(id));
        if (method === 'inspect') {
            if (!expanded.has(key)) {
                await queueExecution(async () => {
                    if (!julia || !clients.has(id) || expanded.has(key)) return;
                    remember(path, await inspect({ inspect: path }));
                });
            }
            const children = (expanded.get(key)?.children ?? []).map(row => formatRow(row));
            return { children, length: children.length };
        }
        if (method === 'clipboard_format') {
            const text = await queueExecution(() => inspect({ copy: path }));
            const content = params.format === 'text/html'
                ? '<pre>' + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</pre>'
                : text;
            return { content };
        }
        throw new Error('This Julia object can be inspected by expanding its row in Variables.');
    }

    const variables = {
        showConsole,
        tables: explorers.queries,
        get module() { return mod; },
        watch() { return Array.from(expanded.values(), item => item.path); },
        async accept(api, moduleName, watch, snapshot) {
            await connect(api);
            julia = api;
            if (mod !== moduleName) {
                explorers.reset();
                expanded.clear();
                mod = moduleName;
            }
            const active = vscode.window.activeTerminal;
            if (active?.name.startsWith('Julia REPL')) terminal = active;
            update(watch, snapshot);
            warned = false;
        },
        warn(error) {
            if (warned) return;
            warned = true;
            console.warn('Julia Script Cells: Variables update failed', error);
            void vscode.window.showWarningMessage('Julia ran the cell, but Variables could not refresh. The displayed values may be out of date.');
        },
        add(id, type, messages) {
            if (type !== channel) return false;
            clients.set(id, messages);
            // Give the workbench time to attach its refresh listener on a newly opened view.
            const version = revision;
            setImmediate(() => {
                if (version === revision) send(id, { method: 'refresh', params: list() });
            });
            return true;
        },
        listClients(type) {
            const tables = explorers.list(type);
            if (type && type !== channel) return tables;
            return { ...tables, ...Object.fromEntries([...clients.keys()].map(id => [id, channel])) };
        },
        remove(id) { clients.delete(id); explorers.remove(id); },
        async handle(id, parent, message) {
            if (!clients.has(id)) return explorers.handle(id, parent, message);
            try {
                const result = await request(id, message.method, message.params);
                send(id, { id: message.id, result }, parent);
            } catch (error) {
                send(id, { id: message.id, error: { code: -32000,
                    message: error.code ? 'Unable to read this Julia variable. Refresh Variables.' : error.message } }, parent);
            }
        },
        reset,
        close() {
            clients.clear();
            reset();
        }
    };
    return variables;
}

module.exports = { createVariables };
