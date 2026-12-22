const assert = require('node:assert/strict');
const manifest = require('./package.json');

function rgb(hex) {
    return hex.slice(1, 7).match(/../g).map(value => parseInt(value, 16) / 255);
}

function luminance(color) {
    const [r, g, b] = color.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

for (const entry of manifest.contributes.themes) {
    assert.ok(manifest.files.includes(entry.path.slice(2)), 'The VSIX must include ' + entry.path);
    const theme = require(entry.path);
    assert.equal(theme.name, entry.label);
    assert.equal(entry.uiTheme, theme.type === 'light' ? 'vs' : 'vs-dark');
    const c = theme.colors;
    for (const { id } of manifest.contributes.colors) assert.ok(c[id], id);
    for (const color of Object.values(c)) assert.match(color, /^#[a-f\d]{6}([a-f\d]{2})?$/i);
    assert.equal(c['positronPlots.background'], '#FFFFFF');
    assert.equal(new Set(['editor', 'positronVariables', 'positronConsole'].map(k => c[k + '.background'])).size, 3);
    for (const id of ['panel.border', 'sideBar.border', 'activityBar.border', 'tab.border']) {
        assert.equal(c[id].slice(-2), '00', id);
    }

    let minimum = Infinity;
    function check(ink, surface, overlay) {
        const bg = rgb(c[surface]);
        if (overlay) {
            const alpha = parseInt(c[overlay].slice(-2), 16) / 255;
            rgb(c[overlay]).forEach((x, i) => { bg[i] = x * alpha + bg[i] * (1 - alpha); });
        }
        const a = luminance(rgb(c[ink] ?? ink)), b = luminance(bg);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        assert.ok(ratio >= 4.5, [theme.name, ink, surface, overlay, ratio.toFixed(2)].join(' '));
        minimum = Math.min(minimum, ratio);
    }
    for (const part of ['editor', 'sideBarSectionHeader', 'activityBar', 'statusBar', 'button',
        'positronVariables', 'positronConsole', 'positronDataExplorer', 'positronActionBar']) {
        check(part + '.foreground', part + '.background');
    }
    for (const role of ['heading', 'childHeading']) {
        check('juliaScriptCells.' + role + 'Foreground', 'juliaScriptCells.' + role + 'Background',
            'juliaScriptCells.activeBackground');
    }
    check('editor.foreground', 'juliaScriptCells.outputBackground');
    check('errorForeground', 'juliaScriptCells.outputBackground');
    check('juliaScriptCells.outputTimingForeground', 'juliaScriptCells.outputBackground');
    check('editorCodeLens.foreground', 'editor.background');
    check('positronVariables.foreground', 'positronVariables.activeSelectionBackground');
    check('positronDataGrid.foreground', 'positronDataExplorer.background', 'positronDataGrid.selectionBackground');
    for (const { settings } of theme.tokenColors) {
        check(settings.foreground, 'editor.background', 'juliaScriptCells.activeBackground');
        check(settings.foreground, 'positronConsole.background');
    }
    console.log('PASS: ' + theme.name + ' pane colors, white canvas and text contrast (minimum ' + minimum.toFixed(2) + ':1)');
}
