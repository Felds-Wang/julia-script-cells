const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createVariables } = require('./positronVariables');
const { executeWithOutput } = require('./cellCapture');

async function verify() {
    const events = [];
    const terminal = { name: 'Julia REPL' };
    let closeTerminal;
    const vscode = {
        window: { activeTerminal: terminal, onDidCloseTerminal: fn => { closeTerminal = fn; } },
        commands: { executeCommand(_command, options) { assert.equal(options.preserveFocus, true); } }
    };
    const variables = createVariables(vscode, { subscriptions: [] }, async () => {});
    assert.equal(variables.add('client', 'positron.variables', { fire(e) { events.push(e); } }), true);
    assert.equal(variables.add('other', 'positron.help'), false);
    const query = async (method, params) => {
        await variables.handle('client', 'parent', { method, params, id: 'request' });
        const response = events.at(-1);
        assert.equal(response.parent_id, 'parent');
        assert.equal(response.data.id, 'request');
        return response.data;
    };
    const row = (access_key, display_value) => ({ access_key, display_value, fingerprint: display_value });
    const key = 'a $value "quoted"';
    let inspected = 0;
    let iteration = 0;
    const julia = {
        executeInREPL(code, options) {
            assert.equal(options.mod, 'Main');
            assert.equal(options.showCodeInREPL, false);
            assert.ok(!code.includes(key));
            const query = code.includes('.workspace,');
            const dir = JSON.parse(code.match(query ? /, ("[^"]+")\);$/ : /, ("[^"]+"), false, "", true\);$/)[1]);
            const request = JSON.parse(fs.readFileSync(path.join(dir, 'request.json')));
            let result;
            if (query) {
                inspected++;
                if (request.inspect) {
                    assert.deepEqual(request.inspect, [key]);
                    result = [row('1', '2')];
                } else {
                    result = '<USD & EUR>';
                }
            } else {
                iteration++;
                const rows = [row('premium', '1000'), { ...row(key, '[…]'), kind: 'table' }];
                if (iteration === 1) rows.push(row('before', '1'));
                result = { rows, branches: request.watch.map(() => [row('1', '3')]) };
            }
            fs.writeFileSync(path.join(dir, 'variables.json'), JSON.stringify(result));
            return iteration === 2 ? { stackframe: [], inline: 'intentional failure' } : {};
        }
    };
    const run = () => executeWithOutput(julia, 'test()', { line: 0, filename: 'test.jl', mod: 'Main' }, { variables });
    await run();
    const list = (await query('list')).result;
    assert.equal(list.length, 3);
    assert.deepEqual(list.variables.map(v => v.has_viewer), [false, true, false]);
    assert.equal((await query('inspect', { path: [key] })).result.children[0].display_value, '2');
    assert.ok((await run()).stackframe);
    const update = events.at(-1).data.params;
    assert.deepEqual(update.assigned.map(r => r.access_key), [key]);
    assert.deepEqual(update.removed, ['before']);
    assert.equal((await query('inspect', { path: [key] })).result.children[0].display_value, '3');
    assert.equal(inspected, 1);
    assert.equal((await query('clipboard_format', { path: [key], format: 'text/html' })).result.content,
        '<pre>&lt;USD &amp; EUR&gt;</pre>');
    assert.ok((await query('delete', { names: ['premium'] })).error);
    closeTerminal(terminal);
    assert.equal((await query('list')).result.length, 0);
    variables.remove('client');
    assert.deepEqual(variables.listClients(), {});
    console.log('PASS: native Variables protocol, live inspection, errors, escaped keys, copy, removal and REPL reset');
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
