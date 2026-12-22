# This file is included by the capture helper in the existing Julia REPL.
module VariableInspector

import Dates

const LIMIT = 100
const RealValue = Union{Bool, Base.BitInteger, Float16, Float32, Float64}
const Numeric = Union{RealValue, Rational{<:Base.BitInteger}, Complex{<:RealValue}}
const Scalar = Union{Numeric, Char, String, Symbol, Missing, Nothing, Dates.Date, Dates.DateTime, Dates.Time}
const Sequence = Union{Array, BitArray, UnitRange{<:Base.BitInteger}, StepRange{<:Base.BitInteger,<:Base.BitInteger},
                       StepRangeLen{<:RealValue}, LinRange{<:RealValue}}
const Child = Tuple{String,String,Any}

# Never use show, getproperty or eval on arbitrary objects while browsing the workspace.
function typename_text(t)
    t isa Union && return "Union{" * join(typename_text.(Base.uniontypes(t)), ", ") * "}"
    t === Union{} && return "Union{}"
    t isa DataType || t isa UnionAll || return "Any"
    return String(nameof(t))
end

function type_text(@nospecialize(x))
    t = typeof(x)
    if x isa Array
        name = ndims(x) == 1 ? "Vector" : ndims(x) == 2 ? "Matrix" : "Array"
        suffix = ndims(x) in (1, 2) ? "" : ", $(ndims(x))"
        return name * "{" * typename_text(eltype(t)) * suffix * "}"
    elseif x isa Dict
        return "Dict{" * join(typename_text.(t.parameters), ", ") * "}"
    end
    x isa Function && return "Function"
    return typename_text(t)
end

function isframe(@nospecialize(x))
    t = typeof(x)
    return nameof(t) == :DataFrame && nameof(parentmodule(t)) == :DataFrames &&
        hasfield(t, :columns) && hasfield(t, :colindex)
end

function classify(@nospecialize(x))
    x isa Bool && return "boolean"
    x isa Number && return "number"
    x isa Union{String, Symbol, Char} && return "string"
    x isa Union{Missing, Nothing} && return "empty"
    x isa Type && return "class"
    x isa Function && return "function"
    isframe(x) && return "table"
    x isa Sequence && return ndims(x) == 2 ? "table" : "collection"
    x isa Tuple && return "collection"
    x isa Union{Dict, NamedTuple} && return "map"
    return "other"
end

function count_children(@nospecialize(x))
    x isa Union{Scalar, Type, Function, Module, Number} && return 0
    x isa Union{Sequence, Tuple, Dict} && return Int(clamp(length(x), 0, typemax(Int)))
    isframe(x) && return length(getfield(x, :columns))
    # Avoid traversing Julia internals (tasks, streams, pointers, runtime state).
    t = typeof(x)
    parentmodule(t) in (Core, Base) && !(x isa NamedTuple) && return 0
    return fieldcount(t)
end

function brief(@nospecialize(x), limit=80)
    x isa String && return repr(first(x, limit))
    x isa Symbol && return ":" * first(String(x), limit)
    x isa BigInt && return ndigits(x; base=2) <= 1024 ? string(x) : "BigInt ($(ndigits(x; base=2)) bits)"
    x isa BigFloat && return precision(x) <= 1024 ? string(x) : "BigFloat ($(precision(x)) bits)"
    x isa Scalar && return repr(x)
    x isa Type && return typename_text(x)
    x isa Function && return "function " * lstrip(String(nameof(typeof(x))), '#')
    x isa Sequence && return join(size(x), "×") * " " * type_text(x)
    x isa Dict && return "Dict($(length(x)))"
    return type_text(x)
end

function children(@nospecialize(x), n)
    out = Child[]
    n == 0 && return out
    if x isa Dict
        for (i, (key, value)) in enumerate(Iterators.take(x, n))
            label = brief(key)
            token = key isa Scalar && length(label) < 80 ? label : "#$i"
            push!(out, (token, label, value))
        end
    elseif isframe(x)
        columns = getfield(x, :columns)
        labels = getfield(getfield(x, :colindex), :names)
        for i in 1:n
            push!(out, (String(labels[i]), String(labels[i]), columns[i]))
        end
    elseif x isa Union{Sequence, Tuple}
        for i in 1:n
            x isa Array && !isassigned(x, i) && continue
            label = x isa Sequence && ndims(x) > 1 ? join(Tuple(CartesianIndices(x)[i]), ", ") : string(i)
            push!(out, (string(i), "[$label]", x[i]))
        end
    else
        for i in 1:n
            isdefined(x, i) || continue
            label = String(fieldname(typeof(x), i))
            push!(out, (label, label, getfield(x, i)))
        end
    end
    return out
end

function preview(@nospecialize(x), entries, total, limit)
    if isframe(x)
        columns = getfield(x, :columns)
        isempty(columns) && return "0 rows × 0 columns"
        first(columns) isa Sequence || return "$total columns"
        return "$(length(first(columns))) rows × $total columns"
    end
    total == 0 && return brief(x, limit)
    if x isa Sequence && ndims(x) == 2
        # Use Julia's row/column notation. A flat column-major preview looks transposed.
        nr, nc = size(x)
        rows, cols = limit == 120 ? (min(nr, 3), min(nc, 4)) : (min(nr, LIMIT), min(nc, LIMIT))
        rows = min(rows, max(1, div(LIMIT, cols)))
        lines = String[]
        for i in 1:rows
            items = [isassigned(x, i, j) ? brief(x[i, j]) : "#undef" for j in 1:cols]
            cols < nc && push!(items, "…")
            push!(lines, join(items, " "))
        end
        rows < nr && push!(lines, "…")
        prefix = limit == 120 ? "$nr×$nc " : ""
        return prefix * "[" * join(lines, "; ") * "]"
    end
    seq = x isa Union{Sequence, Tuple}
    parts = [seq ? brief(v) : label * (x isa Dict ? " => " : " = ") * brief(v) for (_, label, v) in entries]
    total > length(entries) && push!(parts, "…")
    prefix = x isa Sequence && ndims(x) > 1 ? join(size(x), "×") * " " : ""
    left, right = x isa Sequence ? ("[", "]") : x isa Dict ? ("Dict(", ")") : ("(", ")")
    return prefix * left * join(parts, ", ") * right
end

function row(key, label, @nospecialize(x))
    total = count_children(x)
    numeric = x isa Sequence && eltype(x) <: RealValue
    entries = children(x, min(total, numeric ? 5 : LIMIT))
    text = preview(x, Iterators.take(entries, 5), total, 120)
    truncated = (x isa Sequence && ndims(x) == 2 ? size(x, 1) > 3 || size(x, 2) > 4 : total > 5) || length(text) > 120
    display = length(text) > 120 ? first(text, 119) * "…" : text
    bytes = x isa Union{Array, BitArray, String, Symbol} ? sizeof(x) : sizeof(typeof(x))
    # Track changes outside the short preview without hashing or copying whole arrays.
    fingerprint = hash(display)
    if numeric
        # Numeric sampling needs neither formatted strings nor index labels.
        for i in 1:min(total, LIMIT)
            fingerprint = hash(x[i], fingerprint)
        end
    end
    for (_, name, value) in entries
        fingerprint = hash(brief(value), hash(name, fingerprint))
        # A column's shape alone does not change when an entry is edited.
        if value isa Sequence
            for i in 1:min(count_children(value), 4)
                isassigned(value, i) && (fingerprint = hash(brief(value[i]), fingerprint))
            end
        end
    end
    if x isa Sequence && total > LIMIT && isassigned(x, total)
        fingerprint = hash(brief(x[total]), fingerprint)
    end
    type = type_text(x)
    return (access_key=key, display_name=label, display_value=display, display_type=type,
            type_info=type, kind=classify(x), length=total, size=bytes, has_children=!isempty(entries),
            is_truncated=truncated, fingerprint=string(fingerprint))
end

function visible(mod, sym)
    sym in (:Main, :Core, :Base, :include, :eval, :ans, :err, :VSCodeServer, nameof(mod)) && return false
    name = String(sym)
    (startswith(name, "#") || startswith(name, "JuliaScriptCellCapture")) && return false
    isdefined(mod, sym) && !Base.isdeprecated(mod, sym) || return false
    return !(getfield(mod, sym) isa Module)
end

function lookup(mod, path)
    1 <= length(path) <= 32 || throw(ArgumentError("Invalid variable path."))
    symbols = names(mod; all=true)
    sym = findfirst(s -> String(s) == path[1], symbols)
    (sym === nothing || !visible(mod, symbols[sym])) && throw(ArgumentError("Variable unavailable."))
    value = getfield(mod, symbols[sym])
    for key in path[2:end]
        entries = children(value, min(count_children(value), LIMIT))
        i = findfirst(entry -> entry[1] == key, entries)
        i === nothing && throw(ArgumentError("Variable element unavailable."))
        value = entries[i][3]
    end
    return value
end

function variable_rows(mod::Module, path=String[])
    if isempty(path)
        entries = ((String(s), String(s), getfield(mod, s)) for s in names(mod; all=true) if visible(mod, s))
    else
        x = lookup(mod, path)
        entries = children(x, min(count_children(x), LIMIT))
    end
    rows = NamedTuple[]
    for (key, label, value) in entries
        try
            push!(rows, row(key, label, value))
        catch err
            err isa InterruptException && rethrow()
            # A single unavailable value must not prevent the remaining bindings from updating.
        end
    end
    return rows
end

function variable_copy(mod::Module, path)
    x = lookup(mod, path)
    x isa String && return first(x, 65536)
    total = count_children(x)
    return first(preview(x, children(x, min(total, LIMIT)), total, 65536), 65536)
end

include("dataExplorer.jl")

end
using .VariableInspector: variable_rows, variable_copy
