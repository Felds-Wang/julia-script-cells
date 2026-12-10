const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const context = {
    exports: {},
    require: name => name === 'vscode' ? { EndOfLine: { CRLF: 2 } } : require(name)
};
vm.runInNewContext(fs.readFileSync('extension.js', 'utf8') + '\nexports.buildCells = buildCells;', context);

const examples = [
    ['text = """', '# %% inside literal', '# %%> inside literal', '"""'],
    ['#= comment', '#= deeper =#', '# %% inside comment', '=#'],
    ['cmd = `echo', '# %% inside command', '`'],
    ['str = "multiple', '# %% inside literal', 'lines"']
].map(lines => ({
    lines: ['# %% first cell', ...lines, '# %% second cell', '2'],
    expectedStarts: [0, lines.length + 1]
}));
examples.push({
    lines: ['# %% first cell', 'str = """unterminated', '# %% inside literal'],
    expectedStarts: [0]
});

for (const { lines, expectedStarts } of examples) {
    const document = {
        lineCount: lines.length,
        lineAt: line => ({ text: lines[line] }),
        getText: () => lines.join('\n')
    };
    const cells = context.exports.buildCells(document, [/^# %%/]);
    assert.deepEqual(Array.from(cells, cell => cell.start), expectedStarts);
}

console.log('PASS: real markers around Julia strings, commands, and nested block comments');
