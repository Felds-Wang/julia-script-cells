const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { executeWithOutput } = require('./cellCapture');

class Emitter {
    event = listener => { this.listener = listener; };
    fire(value) { this.listener?.(value); }
    dispose() { this.listener = undefined; }
}

async function verify() {
    const events = [];
    let manager, info, session, starts = 0;
    const runtime = {
        registerLanguageRuntimeManager(language, value) {
            assert.equal(language, 'julia');
            manager = value;
            manager.onDidDiscoverRuntime(metadata => { info = metadata; });
        },
        async startLanguageRuntime(id, name, uri, options) {
            assert.equal(id, info.runtimeId);
            assert.equal(options.activate, false);
            session = await manager.createSession(info, { sessionMode: 'console', sessionId: String(++starts) });
            session.onDidReceiveRuntimeMessage(message => events.push(message));
            session.updateSessionName(name);
            await session.start();
            return session;
        }
    };
    const positron = { runtime, window: { async getPlotsRenderSettings() { return { size: { width: 400, height: 250 } }; } } };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync('positronPlots.js', 'utf8'), {
        module, require: id => id === 'positron' ? positron : require(id)
    });
    const { createPositronPlots } = module.exports;
    const context = { subscriptions: [], extension: { packageJSON: require('./package.json') } };
    const api = { env: { appName: 'Visual Studio Code' }, EventEmitter: Emitter,
        extensions: { getExtension: () => true }, window: {} };
    assert.equal(createPositronPlots(api, context), undefined);
    api.env.appName = 'Positron';
    const plots = createPositronPlots(api, context);
    assert.equal(manager, undefined);
    const calls = [];
    let directory;
    const julia = {
        getJuliaExecutable: () => ({ command: '/bin/julia', version: '1.13' }),
        executeInREPL(code) {
            calls.push(code);
            if (code.startsWith('Base.display(')) return {};
            directory = JSON.parse(code.match(/, ("[^"]+"), false, "plotly"\);$/)[1]);
            fs.writeFileSync(path.join(directory, 'stream'), 'printed');
            fs.writeFileSync(path.join(directory, 'value'), '42');
            fs.writeFileSync(path.join(directory, 'figure-10.png'), Buffer.from([0, 1, 2]));
            fs.writeFileSync(path.join(directory, 'figure-2.svg'), '<svg/>');
            fs.writeFileSync(path.join(directory, 'figure-1.plotly'), JSON.stringify({ data: [], layout: { title: 'Annuity' } }));
            return {};
        }
    };
    const evaluate = target => executeWithOutput(julia, 'plot(x)', { filename: 'test.jl', line: 1 }, target);
    const result = await evaluate(plots);
    assert.equal(result.valueText, '42');
    assert.equal(result.stdout, 'printed');
    assert.equal(fs.existsSync(directory), false);
    assert.equal(events.find(e => e.type === 'input').code, 'plot(x)');
    const output = events.filter(e => e.type === 'output');
    assert.equal(output.length, 3);
    assert.equal(output[0].output_location, 'plot');
    assert.ok(output[0].data['application/vnd.plotly.v1+json'].layout.height < 250);
    assert.equal(output[1].data['image/svg+xml'], '<svg/>');
    assert.equal(output[2].data['image/png'], 'AAEC');
    assert.equal(events.at(-1).state, 'idle');
    await evaluate(plots);
    assert.equal(starts, 1);
    await session.shutdown();
    await evaluate(plots);
    assert.equal(starts, 2);
    let restored;
    await evaluate({ format: 'plotly', async open() { throw new Error('No runtime'); }, warn: (_, ok) => { restored = ok; } });
    assert.equal(restored, true);
    assert.equal(calls.length, 5);
    assert.doesNotMatch(calls.at(-1), /plot\(x\)/);
    assert.equal(fs.existsSync(directory), false);
    console.log('PASS: Positron plot order, mixed output, lazy session, recovery, and VS Code isolation');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
