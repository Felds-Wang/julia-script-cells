const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { modify, applyEdits, parse, printParseErrorCode } = require('./vendor/jsonc-parser.cjs');

const extensionId = 'local.julia-script-cells';

function readConfig(file) {
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const bom = original?.startsWith('\uFEFF') ? '\uFEFF' : '';
    const text = original?.slice(bom.length) ?? '{}\n';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const indentation = text.match(/^([ \t]+)"/m)?.[1] ?? '    ';
    const format = { insertSpaces: indentation[0] === ' ', tabSize: indentation.length, eol };
    return { file, original, bom, text, value: parseConfig(file, text), format };
}

function parseConfig(file, text) {
    const errors = [];
    const value = parse(text, errors, { allowEmptyContent: true, allowTrailingComma: true });
    if (errors.length) {
        const { error, offset } = errors[0];
        throw new Error(`Invalid JSONC in ${file} at offset ${offset} (${printParseErrorCode(error)})`);
    }
    if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
        throw new Error(`Expected an object in ${file}`);
    }
    return value ?? {};
}

function update(config, key, value, insertInArray = false) {
    const location = insertInArray ? [key, 0] : [key];
    config.text = applyEdits(config.text, modify(config.text, location, value, {
        formattingOptions: config.format, isArrayInsertion: insertInArray, getInsertionIndex: () => 0
    }));
    config.value = parseConfig(config.file, config.text);
}

function writeConfig(config) {
    const next = config.bom + config.text;
    if (config.original === next) return;
    fs.mkdirSync(path.dirname(config.file), { recursive: true });
    const current = fs.existsSync(config.file) ? fs.readFileSync(config.file, 'utf8') : null;
    if (current !== config.original) throw new Error(`Config changed while installing, try again: ${config.file}`);

    const suffix = randomUUID();
    if (config.original !== null) {
        const backup = `${config.file}.julia-research-${suffix}.bak`;
        fs.writeFileSync(backup, config.original, { flag: 'wx' });
        console.log(`Backup: ${backup}`);
    }
    const temporary = `${config.file}.${suffix}.tmp`;
    try {
        fs.writeFileSync(temporary, next, { flag: 'wx' });
        fs.renameSync(temporary, config.file);
    } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
}

function configure(argv, settings, juliaPath) {
    const proposed = argv.value['enable-proposed-api'];
    if (proposed !== undefined && (!Array.isArray(proposed) || !proposed.every(id => typeof id === 'string'))) {
        throw new Error(`Expected a list of extension IDs for enable-proposed-api in ${argv.file}`);
    }
    if (!proposed) {
        update(argv, 'enable-proposed-api', [extensionId]);
    } else if (!proposed.includes(extensionId)) {
        update(argv, 'enable-proposed-api', extensionId, true);
    }

    const juliaSettings = {
        'julia.executablePath': juliaPath,
        'julia.cellCodeLens.run': false,
        'julia.cellCodeLens.above': false,
        'julia.cellCodeLens.below': false,
        'julia.cellCodeLens.debug': false,
        'julia.useCellHighlighting': false,
        'julia.usePlotPane': true
    };
    for (const [key, value] of Object.entries(juliaSettings)) {
        if (settings.value[key] !== value) update(settings, key, value);
    }
    if (!argv.value['enable-proposed-api']?.includes(extensionId) ||
        Object.entries(juliaSettings).some(([key, value]) => settings.value[key] !== value)) {
        throw new Error('Unable to update VS Code configuration. Check for duplicate settings.');
    }
}

try {
    const [operation, argvFile, settingsFile, juliaPath] = process.argv.slice(2);
    if (!['check', 'apply', 'julia-path'].includes(operation) || !argvFile || !settingsFile ||
        (operation === 'apply' && !juliaPath)) {
        throw new Error('Usage: node config.cjs check|apply|julia-path argv.json settings.json [julia.exe]');
    }
    const argv = readConfig(argvFile);
    const settings = readConfig(settingsFile);
    if (operation === 'julia-path') {
        const value = settings.value['julia.executablePath'];
        if (typeof value === 'string') console.log(value);
    } else {
        configure(argv, settings, juliaPath ?? 'julia');
        if (operation === 'apply') {
            writeConfig(argv);
            writeConfig(settings);
        }
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
