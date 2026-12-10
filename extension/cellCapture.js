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

async function executeWithOutput(julia, code, options) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'julia-cell-'));
    try {
        const helper = literal(path.join(__dirname, 'cellCapture.jl'));
        // A running REPL can still have the previous capture helper loaded after an extension update.
        const call = [
            'if !isdefined(Main, :JuliaScriptCellCaptureV2)',
            '    Base.include(Main, ' + helper + ')',
            'end',
            'Base.invokelatest(Main.JuliaScriptCellCaptureV2.evaluate, @__MODULE__, ' +
                [literal(code), literal(options.filename), options.line, literal(directory), !!options.showCodeInREPL].join(', ') + ');'
        ].join('\n');
        // The final semicolon leaves ans intact and prevents automatic redisplay of the result.
        const result = await julia.executeInREPL(call, { ...options, line: 0, showCodeInREPL: false, showResultInREPL: false });
        if (!result) return result;
        const [stdout, value, elapsed, files] = await Promise.all([
            readDisplay(path.join(directory, 'stream')), readDisplay(path.join(directory, 'value')),
            readDisplay(path.join(directory, 'elapsed')), fs.readdir(directory)
        ]);
        const captured = { ...result, stdout, elapsedNs: elapsed ? Number(elapsed) : undefined };
        if (result.stackframe) return captured;
        return { ...captured, valueText: value, rich: files.includes('plot') };
    } finally {
        await fs.rm(directory, {recursive: true, force: true});
    }
}

module.exports = { executeWithOutput };
