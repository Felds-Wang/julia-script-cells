# Data Explorer works on row indices. The source columns never move.
const OrderValue = Union{RealValue, String, Symbol, Char, Dates.Date, Dates.DateTime, Dates.Time}
const MatrixColumn = SubArray{<:Any, 1, <:Union{Matrix, BitMatrix}, Tuple{Base.Slice{Base.OneTo{Int}}, Int}}

table_null(x) = x === missing || x === nothing || (x isa Base.IEEEFloat && isnan(x))
table_entry(v, i) = isassigned(v, i) ? v[i] : missing
filter_value(x) = x isa Union{Char, Symbol} ? string(x) : x

function order_type(values, nrows)
    values isa Union{Sequence, MatrixColumn} && length(values) == nrows ||
        throw(ArgumentError("Unsupported column storage."))
    T = Base.nonmissingtype(eltype(values))
    isconcretetype(T) && T <: OrderValue && return T

    # An Any matrix can still contain homogeneous numeric and text columns.
    # Check them before calling comparisons, hashing or text conversion.
    T = Union{}
    for i in 1:nrows
        x = table_entry(values, i)
        table_null(x) && continue
        x isa OrderValue && (T === Union{} || typeof(x) === T) ||
            throw(ArgumentError("Choose a column with a single supported scalar type."))
        T = typeof(x)
    end
    return T === Union{} ? String : T
end

function parse_filter_value(T, text)
    text isa String || throw(ArgumentError("Expected a filter value."))
    T <: Union{String, Symbol, Char} && return text
    s = strip(text)
    T === Bool && (s = lowercase(s))
    T === Dates.DateTime && (s = replace(s, ' ' => 'T'))
    value = tryparse(T, s)
    # Integer comparisons can also have fractional or out-of-range bounds.
    if value === nothing && T <: Base.BitInteger
        value = tryparse(Int128, s)
        value === nothing && (value = tryparse(UInt128, s))
        value === nothing && (value = tryparse(Float64, s))
    end
    value === nothing && throw(ArgumentError("Invalid filter value for this Julia column."))
    return value
end

function row_predicate(T, kind, p)
    kind == "is_null" && return table_null
    kind == "not_null" && return !table_null
    kind == "is_true" && T === Bool && return identity
    kind == "is_false" && T === Bool && return !
    text = T <: Union{String, Symbol, Char}
    kind == "is_empty" && text && return isempty
    kind == "not_empty" && text && return !isempty
    p isa AbstractDict || throw(ArgumentError("Unsupported filter for this Julia column."))
    if kind == "compare"
        op = get(Dict("=" => (==), "!=" => (!=), "<" => (<), "<=" => (<=),
                      ">" => (>), ">=" => (>=)), p["op"], nothing)
        op === nothing && throw(ArgumentError("Unknown comparison operator."))
        return Base.Fix2(op, parse_filter_value(T, p["value"]))
    elseif kind in ("between", "not_between")
        lo = parse_filter_value(T, p["left_value"])
        hi = parse_filter_value(T, p["right_value"])
        inside = kind == "between"
        return x -> (lo <= x <= hi) == inside
    elseif kind == "set_membership"
        selected = Set(parse_filter_value(T, s) for s in p["values"])
        inclusive = p["inclusive"]::Bool
        return x -> (x in selected) == inclusive
    elseif kind == "search" && text
        search = p["search_type"]
        search in ("contains", "not_contains", "starts_with", "ends_with") ||
            throw(ArgumentError("Use a literal text filter. Regular expressions are unsupported."))
        normalize = p["case_sensitive"] ? identity : lowercase
        term = normalize(p["term"])
        search == "starts_with" && return x -> startswith(normalize(x), term)
        search == "ends_with" && return x -> endswith(normalize(x), term)
        contains = search == "contains"
        return x -> occursin(term, normalize(x)) == contains
    end
    throw(ArgumentError("Unsupported filter for this Julia column."))
end

function apply_filter!(mask, values, predicate, or_mode, test_null)
    for i in eachindex(mask)
        mask[i] == or_mode && continue
        x = table_entry(values, i)
        mask[i] = (test_null || !table_null(x)) && predicate(filter_value(x))
    end
end

function sort_rows!(rows, values, ascending)
    sort!(rows; alg=Base.Sort.MergeSort, lt=function (i, j)
        a, b = table_entry(values, i), table_entry(values, j)
        table_null(a) && return false
        table_null(b) && return true
        return ascending ? isless(a, b) : isless(b, a)
    end)
end

function order_column(column, spec)
    spec isa AbstractDict || throw(ArgumentError("Choose a column for this filter."))
    index = get(spec, "column_index", nothing)
    index isa Int && index >= 0 || throw(ArgumentError("Invalid Data Explorer column index."))
    try
        return column(index)
    catch err
        err isa BoundsError || rethrow()
        throw(ArgumentError("This column no longer exists. Refresh the table."))
    end
end

function table_order(nrows::Int, column, filters, sort_keys)
    mask = nothing
    for f in filters
        get(f, "is_valid", true) === false && continue
        values = order_column(column, get(f, "column_schema", nothing))
        T = order_type(values, nrows)
        kind = f["filter_type"]
        predicate = row_predicate(T, kind, get(f, "params", nothing))
        condition = get(f, "condition", "and")
        condition in ("and", "or") || throw(ArgumentError("Unknown filter condition."))
        or_mode = mask !== nothing && condition == "or"
        mask === nothing && (mask = trues(nrows))
        apply_filter!(mask, values, predicate, or_mode, kind in ("is_null", "not_null"))
    end
    mask === nothing && isempty(sort_keys) && return 1:nrows
    rows = mask === nothing ? collect(1:nrows) : findall(mask)
    # Stable passes from least to most significant preserve original ties.
    for key in Iterators.reverse(sort_keys)
        values = order_column(column, key)
        order_type(values, nrows)
        sort_rows!(rows, values, key["ascending"]::Bool)
    end
    return rows
end
