const { randomUUID } = require('node:crypto');
const { queueExecution } = require('./cellExecution');

const channel = 'positron.dataExplorer';
const supported = 'supported';
const unsupported = 'unsupported';
const features = {
    search_schema: { support_status: supported, supported_types: ['text_search', 'match_data_types']
        .map(column_filter_type => ({ column_filter_type, support_status: supported })) },
    set_column_filters: { support_status: unsupported, supported_types: [] },
    set_row_filters: { support_status: supported, supports_conditions: supported,
        supported_types: ['between', 'not_between', 'compare', 'is_empty', 'not_empty', 'is_true', 'is_false',
            'is_null', 'not_null', 'search', 'set_membership']
            .map(row_filter_type => ({ row_filter_type, support_status: supported })) },
    set_sort_columns: { support_status: supported },
    get_column_profiles: { support_status: supported, supported_types: [
        { profile_type: 'null_count', support_status: supported }] },
    export_data_selection: { support_status: supported, supported_formats: ['tsv', 'csv'] },
    convert_to_code: { support_status: unsupported, code_syntaxes: [] }
};

function matchesColumn({ column_name, type_display }, { filter_type, params }) {
    if (filter_type === 'match_data_types') return params.display_types.includes(type_display);
    const name = params.case_sensitive ? column_name : column_name.toLowerCase();
    const term = params.case_sensitive ? params.term : params.term.toLowerCase();
    switch (params.search_type) {
        case 'starts_with': return name.startsWith(term);
        case 'ends_with': return name.endsWith(term);
        case 'not_contains': return !name.includes(term);
        default: return name.includes(term);
    }
}

function indices(spec, count) {
    if (spec.indices) return spec.indices.filter(i => i >= 0 && i < count);
    const start = Math.max(0, spec.first_index);
    return Array.from({ length: Math.min(count, spec.last_index + 1) - start }, (_, i) => start + i);
}

// Format only visible floating-point cells. The cached strings, integer IDs,
// sort/filter keys and clipboard export keep Julia's original values.
function formatFloat(value, options) {
    if (typeof value !== 'string' || !options) return value;
    const number = Number(value);
    if (!Number.isFinite(number)) return value;
    const { large_num_digits: large = 2, small_num_digits: small = 4, max_integral_digits: limit = 7 } = options;
    const abs = Math.abs(number);
    if (abs >= 10 ** limit || (abs > 0 && abs < 10 ** -small)) {
        return number.toExponential(large).replace('e', 'E');
    }
    const digits = abs > 0 && abs < 1 ? small : large;
    const text = (Object.is(number, -0) ? '-' : '') + number.toFixed(digits);
    if (!options.thousands_sep) return text;
    const [whole, fraction] = text.split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, () => options.thousands_sep);
    return fraction === undefined ? grouped : grouped + '.' + fraction;
}

function createExplorers(inspect) {
    const views = new Map();

    function emit(view, type, data, parent_id = '') {
        view.messages.fire({ id: randomUUID(), type, parent_id, comm_id: view.id, when: new Date().toISOString(),
            ...(type === 'comm_open' && { target_name: channel }), data });
    }

    function close(view) {
        if (views.delete(view.id)) emit(view, 'comm_closed', {});
    }

    function query(view, offset = 0, left = 0) {
        return { id: view.id, table: view.path, filters: view.filters, sort_keys: view.sort,
            schema_key: view.first?.schema_key, offset, left };
    }

    function update(view, first, notify = false) {
        if (first?.unavailable || first?.error || !first) {
            if (notify) return close(view);
            throw new Error(first?.error || 'This Julia table is no longer available.');
        }
        const old = view.first;
        const changed = old && old.schema_key !== first.schema_key;
        if (changed) {
            view.filters = [];
            view.sort = [];
        }
        view.first = first;
        view.pages.clear();
        if (!notify) return;
        // For small tables the first page is the entire result. Comparing it
        // avoids redrawing an unchanged grid on unrelated cell submissions.
        if (!changed && first.selected <= first.height && first.num_columns <= 32 &&
            JSON.stringify(old) === JSON.stringify(first)) return;
        emit(view, 'comm_data', { jsonrpc: '2.0', method: changed ? 'schema_update' : 'data_update', params: {} });
    }

    function schema(view, column_index) {
        const { schema } = view.first;
        const info = Array.isArray(schema) ? schema[column_index] : { ...schema, column_name: 'V' + (column_index + 1) };
        return { ...info, column_index };
    }

    // Row labels and cell values are separate RPCs. Share the same in-flight
    // request, and keep only a few neighboring pages for back-and-forth scrolling.
    function page(view, row, col) {
        const offset = row - row % view.first.height;
        const left = col - col % 32;
        if (offset === 0 && left === 0) return view.first;
        const key = offset + ',' + left;
        if (view.pages.has(key)) return view.pages.get(key);
        const pending = queueExecution(async () => {
            if (!views.has(view.id)) throw new Error('The table was closed.');
            const result = await inspect(query(view, offset, left));
            if (!result.data) throw new Error(result.error || 'Refresh Variables to reload this table.');
            return result;
        });
        view.pages.set(key, pending);
        pending.catch(() => view.pages.delete(key));
        if (view.pages.size > 4) view.pages.delete(view.pages.keys().next().value);
        return pending;
    }

    async function values(view, spec, col, options) {
        const floating = col !== undefined && schema(view, col).type_display === 'floating';
        const result = [];
        let current;
        let start = -1;
        for (const row of indices(spec, view.first.selected)) {
            const offset = row - row % view.first.height;
            if (start !== offset) {
                start = offset;
                current = await page(view, row, col ?? 0);
            }
            const value = col === undefined ? String(current.rows[row - offset]) : current.data[col % 32]?.[row - offset];
            result.push(floating ? formatFloat(value, options) : value);
        }
        return result;
    }

    async function profiles(view, { callback_id, profiles }) {
        const first = view.first;
        const pending = [];
        const results = profiles.map(({ column_index: i }) => {
            // The UI asks for missing counts even for columns that cannot have
            // missing values. Use the cached page where it covers every row.
            const values = first.data[i];
            if (values && values.length === first.selected) {
                return { null_count: values.filter(value => [1, 2, 4].includes(value)).length };
            }
            if (/^(U?Int(8|16|32|64|128)|Bool|Date|DateTime|Time)$/.test(schema(view, i).type_name)) {
                return { null_count: 0 };
            }
            pending.push(i);
            return {};
        });
        const params = { callback_id, profiles: results };
        if (pending.length) {
            try {
                const data = await queueExecution(() => views.has(view.id) && view.first === first &&
                    inspect({ ...query(view), profiles: pending }));
                if (data?.counts) {
                    let next = 0;
                    for (const item of results) item.null_count ??= data.counts[next++];
                }
            } catch {
                params.error_message = 'Missing counts are unavailable. Refresh Variables.';
            }
        }
        if (views.has(view.id)) emit(view, 'comm_data', { jsonrpc: '2.0', method: 'return_column_profiles', params });
    }

    async function request(view, method, params) {
        const { selected, num_rows, num_columns } = view.first;
        switch (method) {
            case 'get_state':
                return { display_name: view.title, table_shape: { num_rows: selected, num_columns },
                    table_unfiltered_shape: { num_rows, num_columns }, has_row_labels: true,
                    column_filters: [], row_filters: view.filters, sort_keys: view.sort,
                    supported_features: features, connected: true };
            case 'get_schema':
                return { columns: params.column_indices.filter(i => i >= 0 && i < num_columns).map(i => schema(view, i)) };
            case 'search_schema': {
                const matches = [];
                for (let i = 0; i < num_columns; i++) {
                    if (params.filters.every(filter => matchesColumn(schema(view, i), filter))) matches.push(i);
                }
                const order = params.sort_order;
                if (order && order !== 'original') {
                    const key = order.endsWith('name') ? 'column_name' : 'type_display';
                    const dir = order.startsWith('descending') ? -1 : 1;
                    matches.sort((a, b) => dir * schema(view, a)[key].localeCompare(schema(view, b)[key]));
                }
                return { matches };
            }
            case 'get_data_values':
                return { columns: await Promise.all(params.columns.map(c => values(view, c.spec, c.column_index, params.format_options))) };
            case 'get_row_labels':
                return { row_labels: [await values(view, params.selection)] };
            case 'get_column_profiles':
                setImmediate(() => { void profiles(view, params); });
                return {};
            case 'export_data_selection':
                return queueExecution(async () => {
                    if (!views.has(view.id)) throw new Error('The table was closed.');
                    const result = await inspect({ ...query(view), selection: params.selection, format: params.format });
                    if (typeof result.data !== 'string') throw new Error(result.error || 'Unable to copy this selection.');
                    return result;
                });
            case 'set_sort_columns':
            case 'set_row_filters':
                return queueExecution(async () => {
                    if (!views.has(view.id)) throw new Error('The table was closed.');
                    const filters = params.filters ?? view.filters;
                    const sort = params.sort_keys ?? view.sort;
                    const first = await inspect({ ...query(view), filters, sort_keys: sort });
                    update(view, first);
                    view.filters = filters;
                    view.sort = sort;
                    return method === 'set_row_filters' ? { selected_num_rows: first.selected, had_errors: false } : {};
                });
            default:
                throw new Error('Unsupported Julia Data Explorer request: ' + method);
        }
    }

    return {
        open(path, messages) {
            return queueExecution(async () => {
                const view = { id: randomUUID(), path, messages, title: path.at(-1), filters: [], sort: [], pages: new Map() };
                update(view, await inspect(query(view)));
                views.set(view.id, view);
                emit(view, 'comm_open', { title: view.title, variable_path: path, inline_only: false });
                return view.id;
            });
        },
        queries() { return [...views.values()].map(view => query(view)); },
        refresh(tables) {
            for (const { id, ...first } of tables ?? []) {
                const view = views.get(id);
                if (view) update(view, first, true);
            }
        },
        list(type) {
            if (type && type !== channel) return {};
            return Object.fromEntries([...views.keys()].map(id => [id, channel]));
        },
        remove(id) { views.delete(id); },
        reset() { for (const view of views.values()) close(view); },
        async handle(id, parent, message) {
            const view = views.get(id);
            if (!view) return;
            try {
                const result = await request(view, message.method, message.params);
                emit(view, 'comm_data', { jsonrpc: '2.0', id: message.id, result }, parent);
            } catch (error) {
                emit(view, 'comm_data', { jsonrpc: '2.0', id: message.id,
                    error: { code: -32000, message: error.code ? 'Unable to read this Julia table.' : error.message } }, parent);
            }
        }
    };
}

module.exports = { createExplorers };
