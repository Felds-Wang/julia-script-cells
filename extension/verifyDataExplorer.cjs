const assert = require('node:assert/strict');
const { createExplorers } = require('./dataExplorer');

async function test() {
    const events = [];
    const calls = [];
    const messages = { fire(event) { events.push(event); } };
    const first = { schema_key: 'matrix', schema: { type_name: 'Int64', type_display: 'integer' },
        num_rows: 4, selected: 4, num_columns: 2, height: 2, data: [['1','2'],['5','6']], rows: [1,2] };
    const explorer = createExplorers(async q => {
        calls.push(q);
        if (q.selection) return { format: 'tsv', data: '6' };
        if (q.offset === 2) return { ...first, data: [['3','4'],['7','8']], rows: [3,4] };
        if (q.filters.length) return { ...first, selected: 1, data: [['4'],['8']], rows: [4] };
        return first;
    });
    const path = ['policy', 'scenarios'];
    const id = await explorer.open(path, messages);
    assert.equal(events[0].target_name, 'positron.dataExplorer');
    assert.equal(events[0].type, 'comm_open');
    assert.deepEqual(events[0].data.variable_path, path);
    assert.equal(explorer.list('positron.dataExplorer')[id], 'positron.dataExplorer');
    assert.deepEqual(explorer.list('positron.variables'), {});
    let counter = 0;
    async function rpc(method, params = {}) {
        const parent = String(++counter);
        await explorer.handle(id, parent, { id: parent, method, params });
        const response = events.find(e => e.parent_id === parent);
        assert.equal(response.data.id, parent);
        assert.equal(response.data.error, undefined);
        return response.data.result;
    }
    const state = await rpc('get_state');
    assert.equal(state.display_name, 'scenarios');
    assert.equal(state.table_shape.num_rows, 4);
    const schema = await rpc('get_schema', { column_indices: [1] });
    assert.equal(schema.columns[0].column_name, 'V2');
    assert.deepEqual(await rpc('search_schema', { filters: [{ filter_type: 'text_search',
        params: { term: 'v2', search_type: 'contains', case_sensitive: false } }] }), { matches: [1] });
    const spec = { first_index: 1, last_index: 3 };
    const [cells, labels] = await Promise.all([
        rpc('get_data_values', { columns: [0,1].map(column_index => ({ column_index, spec })) }),
        rpc('get_row_labels', { selection: spec })
    ]);
    assert.deepEqual(cells.columns, [['2','3','4'],['6','7','8']]);
    assert.deepEqual(labels.row_labels, [['2','3','4']]);
    assert.equal(calls.length, 2);
    await rpc('get_column_profiles', { callback_id: 'count', profiles: [{ column_index: 0 }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.at(-1).data.method, 'return_column_profiles');
    assert.equal(events.at(-1).data.params.profiles[0].null_count, 0);
    assert.equal(calls.length, 2);
    const sort_keys = [{ column_index: 1, ascending: false }];
    await rpc('set_sort_columns', { sort_keys });
    const result = await rpc('set_row_filters', { filters: [{ filter_type: 'compare' }] });
    assert.equal(result.selected_num_rows, 1);
    assert.deepEqual(explorer.queries()[0].sort_keys, sort_keys);
    assert.deepEqual((await rpc('get_row_labels', { selection: { indices: [0] } })).row_labels, [['4']]);
    assert.equal((await rpc('export_data_selection', { selection: {}, format: 'tsv' })).data, '6');
    explorer.refresh([{ id, ...first }]);
    assert.equal(events.at(-1).data.method, 'data_update');
    explorer.refresh([{ id, ...first, schema_key: 'new' }]);
    assert.equal(events.at(-1).data.method, 'schema_update');
    assert.deepEqual(explorer.queries()[0].sort_keys, []);
    assert.deepEqual(explorer.queries()[0].filters, []);
    const data = [['0.015','9471.304530701671','1e-10','-3e9',1,2,10,11,'-0.0'], ['9007199254740993']];
    explorer.refresh([{ id, ...first, height: 9, selected: 9, num_rows: 9, schema_key: 'floats',
        schema: [{ type_display: 'floating' }, { type_display: 'integer' }], data }]);
    const formatted = await rpc('get_data_values', { format_options: {
        large_num_digits: 2, small_num_digits: 4, max_integral_digits: 7, thousands_sep: '' },
        columns: [{ column_index: 0, spec: { first_index: 0, last_index: 8 } },
            { column_index: 1, spec: { indices: [0] } }] });
    assert.deepEqual(formatted.columns, [['0.0150', '9471.30', '1.00E-10', '-3.00E+9', 1, 2, 10, 11, '-0.00'], ['9007199254740993']]);
    assert.equal(data[0][1], '9471.304530701671', 'display rounding cannot change cached values');
    explorer.refresh([{ id, unavailable: true }]);
    assert.equal(events.at(-1).type, 'comm_closed');
    assert.deepEqual(explorer.list(), {});
    await explorer.open(path, messages);
    explorer.reset();
    assert.deepEqual(explorer.queries(), []);
    console.log('PASS: native Data Explorer events, paging, missing counts, copy, filters, sorting and refresh');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
