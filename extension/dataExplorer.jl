# Included in VariableInspector. Only indices survive a request, never the
# user's table. A plain view uses a range, including for very tall matrices.
include("tableOrder.jl")

const table_orders = Dict{String,Tuple{UInt,Vector{Int}}}()

function table_type(T)
    T = Base.nonmissingtype(T)
    T === Union{} && return "unknown"
    T === Bool && return "boolean"
    T <: Base.BitInteger && return "integer"
    T <: Union{Float16, Float32, Float64} && return "floating"
    T <: Union{String, Char, Symbol} && return "string"
    T === Dates.Date && return "date"
    T === Dates.DateTime && return "datetime"
    T === Dates.Time && return "time"
    return "object"
end

# Positron reserves numeric codes for special values. All regular values
# travel as strings, so large integer identifiers keep their exact digits.
function table_value(@nospecialize(x))
    x === missing && return 1
    x === nothing && return 4
    if x isa Union{Float16,Float32,Float64}
        isnan(x) && return 2
        isinf(x) && return x > 0 ? 10 : 11
    end
    if x isa String
        return sizeof(x) > 1024 && ncodeunits(first(x, 1024)) < sizeof(x) ? first(x, 1023) * "…" : x
    end
    x isa Union{RealValue, Symbol, Char, Dates.Date, Dates.DateTime, Dates.Time} && return string(x)
    return brief(x)
end

function table_column(values, rows)
    return Any[isassigned(values, i) ? table_value(values[i]) : "#undef" for i in rows]
end

function null_count(values, rows)
    T = eltype(values)
    T <: Union{Base.BitInteger, Bool, Dates.Date, Dates.Time, Dates.DateTime} && return 0
    return count(i -> table_null(table_entry(values, i)), rows)
end

function selection_indices(selection, axis, count)
    kind, spec = selection["kind"], selection["selection"]
    kind == "single_cell" && return [spec[axis * "_index"]]
    startswith(kind, axis) || startswith(kind, "cell") || return 0:count-1
    prefix = startswith(kind, "cell") ? axis * "_" : ""
    endswith(kind, "_indices") && return spec[prefix * "indices"]
    return spec["first_" * prefix * "index"]:spec["last_" * prefix * "index"]
end

function export_text(@nospecialize(value))
    value === missing && return "NA"
    value === nothing && return "nothing"
    value isa String && return value
    value isa OrderValue && return string(value)
    return brief(value)
end

function export_table(column, labels, order, nc, selection, format)
    rows = selection_indices(selection, "row", length(order))
    cols = selection_indices(selection, "column", nc)
    length(rows) * length(cols) <= 100_000 || throw(ArgumentError("Please copy at most 100,000 cells at once."))
    sep = format == "csv" ? ',' : '\t'
    io = IOBuffer()
    function write_field(text)
        sizeof(text) + position(io) < 4 * 1024^2 || throw(ArgumentError("Please copy less than 4 MiB at once."))
        if occursin(sep, text) || occursin('"', text) || occursin('\n', text) || occursin('\r', text)
            print(io, '"', replace(text, '"' => "\"\""), '"')
        else
            print(io, text)
        end
    end
    values = [column(j) for j in cols]
    single = selection["kind"] == "single_cell"
    if !single
        for (k, j) in enumerate(cols)
            k > 1 && print(io, sep)
            write_field(isnothing(labels) ? "V$(j+1)" : String(labels[j+1]))
        end
    end
    for row in rows
        single || print(io, '\n')
        i = order[row+1]
        for (k, v) in enumerate(values)
            k > 1 && print(io, sep)
            text = isassigned(v, i) ? export_text(v[i]) : "#undef"
            single && sizeof(text) < 4 * 1024^2 && return (data=text, format=format)
            write_field(text)
        end
    end
    return (data=String(take!(io)), format=format)
end

function table_page(mod, query)
    try
        x = lookup(mod, query["table"])
        frame = isframe(x)
        if frame
            columns = getfield(x, :columns)
            labels = getfield(getfield(x, :colindex), :names)
            all(c -> c isa Sequence, columns) || return (error="This DataFrame uses a custom column storage type. Use collect on these columns first.",)
            nr, nc = isempty(columns) ? 0 : length(first(columns)), length(columns)
        elseif x isa Sequence && ndims(x) == 2
            nr, nc = size(x)
        else
            return (unavailable=true,)
        end

        column(j) = frame ? columns[j+1] : view(x, :, j+1)
        id = query["id"]
        offset, left = query["offset"], query["left"]
        first_page = offset == left == 0 && !haskey(query, "profiles") && !haskey(query, "selection")
        schema = if first_page
            if frame
                [(column_name=String(labels[j]), type_name=typename_text(eltype(columns[j])),
                  type_display=table_type(eltype(columns[j]))) for j in eachindex(columns)]
            else
                (type_name=typename_text(eltype(x)), type_display=table_type(eltype(x)))
            end
        end
        # A new schema invalidates filters referring to the preceding columns.
        changed = first_page && haskey(query, "schema_key") && query["schema_key"] != string(hash((schema, nc)))
        signature = hash((objectid(x), nr, nc, query["filters"], query["sort_keys"]))
        cached = get(table_orders, id, nothing)
        order = if changed
            1:nr
        elseif !first_page && cached !== nothing && cached[1] == signature
            cached[2]
        else
            table_order(nr, column, query["filters"], query["sort_keys"])
        end
        if haskey(query, "profiles")
            return (counts=[null_count(column(i), order) for i in query["profiles"]],)
        elseif haskey(query, "selection")
            return export_table(column, frame ? labels : nothing, order, nc, query["selection"], query["format"])
        end
        if first_page
            delete!(table_orders, id)
            if order isa Vector{Int} && length(order) <= 4_000_000
                sum(item -> length(item[2]), values(table_orders); init=0) + length(order) > 4_000_000 && empty!(table_orders)
                table_orders[id] = (signature, order)
            end
        end
        height = clamp(div(4096, clamp(nc, 1, 32)), 128, 512)
        rows = order[offset+1:min(offset+height, length(order))]
        data = [table_column(column(j), rows) for j in left:min(left+32, nc)-1]
        return (schema=schema, schema_key=first_page ? string(hash((schema, nc))) : "", height=height,
                num_rows=nr, num_columns=nc, selected=length(order), rows=collect(rows), data=data)
    catch err
        err isa InterruptException && rethrow()
        if err isa ArgumentError
            startswith(err.msg, "Variable ") && return (unavailable=true,)
            return (error=err.msg,)
        end
        return (error="Julia could not read this table. Check the data type and refresh Variables.",)
    end
end
