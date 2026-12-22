const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

// A Julia literal must also escape interpolation. Never splice the cell directly into wrapper code.
function literal(text) {
    return JSON.stringify(text).replaceAll('$', '\\$');
}

async function readDisplay(file) {
    let handle;
    try {
        handle = await fs.open(file, 'r');
    } catch (error) {
        if (error.code === 'ENOENT') return '';
        throw error;
    }
    try {
        const limit = 64 * 1024;
        const size = (await handle.stat()).size;
        const buffer = Buffer.alloc(Math.min(size, limit));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        return buffer.toString('utf8', 0, bytesRead) + (size > limit ? '\n… (showing the first 64 KiB)' : '');
    } finally {
        await handle.close();
    }
}

const mimeTypes = {
    plotly: 'application/vnd.plotly.v1+json', svg: 'image/svg+xml',
    png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif'
};

async function publishPlots(plots, julia, code, options, directory, files) {
    const figures = files.filter(file => /^figure-\d+\.(plotly|svg|png|jpeg|gif)$/.test(file))
        .sort((a, b) => parseInt(a.slice(7), 10) - parseInt(b.slice(7), 10));
    if (!figures.length) return;
    let target;
    try {
        target = await plots.open(julia, code);
        for (const file of figures) {
            const format = path.extname(file).slice(1);
            const data = await fs.readFile(path.join(directory, file), ['plotly', 'svg'].includes(format) ? 'utf8' : 'base64');
            await target.show(mimeTypes[format], format === 'plotly' ? JSON.parse(data) : data);
        }
    } catch (error) {
        // Replay only the captured images if the Positron session could not start. Never rerun the code.
        if (!target) {
            try {
                const calls = figures.map(file => {
                    const format = path.extname(file).slice(1);
                    const text = ['plotly', 'svg'].includes(format) ? ', Base.String' : '';
                    return 'Base.display(Base.MIME(' + literal(mimeTypes[format]) + '), Base.read(' +
                        literal(path.join(directory, file)) + text + '));';
                });
                const result = await julia.executeInREPL(calls.join('\n'), options);
                if (result && !result.stackframe) return plots.warn(error, true);
            } catch { /* Report the display failure separately from cell execution. */ }
        }
        plots.warn(error, false);
    } finally {
        target?.finish?.();
    }
}

const helper = [
    'if !isdefined(Main, :JuliaScriptCellCaptureV6)',
    '    Base.include(Main, ' + literal(path.join(__dirname, 'cellCapture.jl')) + ')',
    'end'
].join('\n');

async function readWorkspace(directory) {
    return JSON.parse(await fs.readFile(path.join(directory, 'variables.json'), 'utf8'));
}

// Keys and paths are data, never Julia expressions. Inspection does not run a cell.
async function inspectWorkspace(julia, mod, request) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'julia-variables-'));
    try {
        await fs.writeFile(path.join(directory, 'request.json'), JSON.stringify(request));
        const call = helper + '\nBase.invokelatest(Main.JuliaScriptCellCaptureV6.workspace, @__MODULE__, ' +
            literal(directory) + ');';
        await julia.executeInREPL(call, { filename: 'REPL', mod, line: 0, column: 0,
            showCodeInREPL: false, showResultInREPL: false, showErrorInREPL: false });
        return await readWorkspace(directory);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
}

async function executeWithOutput(julia, code, options, plots, refreshTables = true) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'julia-cell-'));
    try {
        const variables = plots?.variables;
        const watch = variables?.watch();
        if (variables) {
            const tables = variables.tables?.();
            await fs.writeFile(path.join(directory, 'request.json'),
                JSON.stringify(tables?.length ? { watch, tables, refreshTables } : { watch }));
        }
        const args = [literal(code), literal(options.filename), options.line, literal(directory),
            !!options.showCodeInREPL, literal(plots?.format ?? '')];
        if (variables) args.push(true);
        const call = helper + '\nBase.invokelatest(Main.JuliaScriptCellCaptureV6.evaluate, @__MODULE__, ' +
            args.join(', ') + ');';
        // The final semicolon leaves ans intact and prevents automatic redisplay of the result.
        const transport = { ...options, line: 0, showCodeInREPL: false, showResultInREPL: false };
        const result = await julia.executeInREPL(call, transport);
        if (!result) return result;
        const [stdout, value, elapsed, files] = await Promise.all([
            readDisplay(path.join(directory, 'stream')), readDisplay(path.join(directory, 'value')),
            readDisplay(path.join(directory, 'elapsed')), fs.readdir(directory)
        ]);
        if (variables) {
            try {
                await variables.accept(julia, options.mod, watch, await readWorkspace(directory));
            } catch (error) {
                variables.warn(error);
            }
        }
        const captured = { ...result, stdout, elapsedNs: elapsed ? Number(elapsed) : undefined };
        if (!result.stackframe) Object.assign(captured, { valueText: value, rich: files.includes('plot') });
        // An editor submission has one Console entry, even if the cell emits several figures.
        const output = plots?.beginCell?.(code);
        try {
            const target = output ? { open: () => ({ show: output.show }), warn: plots.warn } : plots;
            if (target) await publishPlots(target, julia, code, transport, directory, files);
            output?.write(captured);
        } finally {
            output?.finish();
        }
        return captured;
    } finally {
        await fs.rm(directory, {recursive: true, force: true});
    }
}

module.exports = { executeWithOutput, inspectWorkspace };
