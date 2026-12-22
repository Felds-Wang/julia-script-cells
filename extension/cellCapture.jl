module JuliaScriptCellCaptureV6

using REPL

# Leave unsupported formats and Editor Mode to Julia's usual display stack.
const plot_mimes = MIME.(["application/vnd.plotly.v1+json", "application/vnd.julia-vscode.plotpane+html",
    "application/vnd.vegalite.v5+json", "application/vnd.vegalite.v4+json", "application/vnd.vegalite.v3+json",
    "application/vnd.vega.v5+json", "application/vnd.vega.v4+json", "application/vnd.vega.v3+json",
    "image/png", "image/svg+xml", "image/gif", "image/jpeg"])

isplot(value) = any(mime -> Base.invokelatest(showable, mime, value), plot_mimes)
# Inline output scrolls independently of the terminal. Keep a bound for large objects.
textcontext(io) = IOContext(io, :limit => true, :color => false, :displaysize => (256, 160))

const native_formats = (MIME"application/vnd.plotly.v1+json"() => "plotly",
    MIME"image/svg+xml"() => "svg", MIME"image/png"() => "png",
    MIME"image/jpeg"() => "jpeg", MIME"image/gif"() => "gif")

mutable struct CellTextDisplay <: AbstractDisplay
    io::IO
    directory::String
    native::String
    count::Int
end

function saveplot(d, value, requested=nothing)
    isempty(d.native) && return false
    for (mime, ext) in native_formats
        ext == "plotly" && d.native != "plotly" && continue
        if requested === nothing
            Base.invokelatest(showable, mime, value) || continue
        else
            requested == mime || continue
        end
        content = try
            Base.invokelatest(repr, mime, value)
        catch err
            err isa InterruptException && rethrow()
            continue
        end
        # Avoid exceeding the editor's message limit. Julia can display larger objects directly.
        sizeof(content) <= 32 * 1024^2 || continue
        d.count += 1
        write(joinpath(d.directory, "figure-$(d.count).$ext"), content)
        return true
    end
    return false
end

Base.displayable(d::CellTextDisplay, m::MIME) = !isempty(d.native) &&
    any(pair -> first(pair) == m && (last(pair) != "plotly" || d.native == "plotly"), native_formats)
function Base.display(d::CellTextDisplay, m::MIME, value)
    saveplot(d, value, m) || throw(MethodError(display, (d, m, value)))
    return nothing
end
Base.displayable(::CellTextDisplay, ::MIME"text/plain") = true
function Base.display(d::CellTextDisplay, mime::MIME"text/plain", value)
    Base.invokelatest(show, textcontext(d.io), mime, value)
    println(d.io)
end
function Base.display(d::CellTextDisplay, value)
    if isplot(value)
        saveplot(d, value) || throw(MethodError(display, (d, value)))
        return nothing
    end
    display(d, MIME"text/plain"(), value)
end

function write_value(io, value)
    Base.invokelatest(show, textcontext(io), MIME"text/plain"(), value)
end
function write_value(io, value::NamedTuple)
    if isempty(value)
        print(io, value)
        return
    end
    for (index, (field, item)) in enumerate(pairs(value))
        index > 1 && println(io)
        print(io, field, " = ")
        Base.invokelatest(show, textcontext(io), item)
    end
end

# Use the JSON codec already loaded in the Julia extension's REPL. Send only
# previews, page values or explicit selections, never the live user objects.
function workspace(mod, directory, failed=false)
    try
        if !isdefined(@__MODULE__, :VariableInspector)
            include(joinpath(@__DIR__, "variables.jl"))
        end
        json = Main.VSCodeServer.JSON
        request = json.parse(read(joinpath(directory, "request.json"), String))
        if !failed && !get(request, "refreshTables", true)
            delete!(request, "tables")
        end
        result = Base.invokelatest(workspace_result, mod, request)
        write(joinpath(directory, "variables.json"), json.json(result))
    catch err
        err isa InterruptException && rethrow()
        # A preview failure must not replace the cell result or its exception.
        write(joinpath(directory, "variables-error"), string(nameof(typeof(err))))
    end
    # The Julia extension assigns the result of every request to ans.
    return isdefined(Main, :ans) ? getfield(Main, :ans) : nothing
end

function workspace_result(mod, request)
    if haskey(request, "table")
        return VariableInspector.table_page(mod, request)
    elseif haskey(request, "copy")
        return variable_copy(mod, request["copy"])
    elseif haskey(request, "inspect")
        return variable_rows(mod, request["inspect"])
    end
    rows = variable_rows(mod)
    # Keep previously expanded branches current without another REPL submission.
    branches = map(request["watch"]) do path
        try
            variable_rows(mod, path)
        catch err
            err isa InterruptException && rethrow()
            # The binding may have changed type or disappeared.
            nothing
        end
    end
    # Refresh open viewers in this same submission, avoiding a terminal switch.
    empty!(VariableInspector.table_orders)
    if haskey(request, "tables")
        tables = [merge((id=q["id"],), VariableInspector.table_page(mod, q)) for q in request["tables"]]
        return (; rows, branches, tables)
    end
    return (; rows, branches)
end

function evaluate(mod, code, file, line, directory, echo, native="", variables=false)
    failed = true
    try
        value = run_cell(mod, code, file, line, directory, echo, native)
        failed = false
        return value
    finally
        variables && Base.invokelatest(workspace, mod, directory, failed)
    end
end

function run_cell(mod, code, file, line, directory, echo, native)
    if echo
        print("julia> ", code, '\n')
    end
    val, display_state = open(joinpath(directory, "stream"), "w") do io
        d = CellTextDisplay(io, directory, native, 0)
        pushdisplay(d)
        try
            result = redirect_stdio(stdout=io, stderr=io) do
                source = repeat("\n", line) * code
                started = Base.time_ns()
                try
                    Base.invokelatest(Base.include_string, REPL.softscope, mod, source, file)
                finally
                    elapsed = Base.time_ns() - started
                    open(output -> print(output, elapsed), joinpath(directory, "elapsed"), "w")
                end
            end
            (result, d)
        finally
            popdisplay(d)
        end
    end
    if val !== nothing && !REPL.ends_with_semicolon(code)
        if isplot(val)
            saveplot(display_state, val) || Base.invokelatest(display, val)
            touch(joinpath(directory, "plot"))
        else
            open(joinpath(directory, "value"), "w") do io
                write_value(io, val)
            end
        end
    end
    return val
end

end
