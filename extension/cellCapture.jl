module JuliaScriptCellCaptureV2

using REPL

# A textual display stays with the cell. Rich MIME objects fall through to Julia's display stack.
const plot_mimes = MIME.(["application/vnd.plotly.v1+json", "application/vnd.julia-vscode.plotpane+html",
    "application/vnd.vegalite.v5+json", "application/vnd.vegalite.v4+json", "application/vnd.vegalite.v3+json",
    "application/vnd.vega.v5+json", "application/vnd.vega.v4+json", "application/vnd.vega.v3+json",
    "image/png", "image/svg+xml", "image/gif", "image/jpeg"])

isplot(value) = any(mime -> Base.invokelatest(showable, mime, value), plot_mimes)
textcontext(io) = IOContext(io, :limit => true, :color => false, :displaysize => (24, 100))

struct CellTextDisplay <: AbstractDisplay
    io::IO
end
Base.displayable(::CellTextDisplay, ::MIME"text/plain") = true
function Base.display(d::CellTextDisplay, mime::MIME"text/plain", value)
    Base.invokelatest(show, textcontext(d.io), mime, value)
    println(d.io)
end
function Base.display(d::CellTextDisplay, value)
    isplot(value) && throw(MethodError(display, (d, value)))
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

function evaluate(mod, code, file, line, directory, echo)
    if echo
        print("julia> ", code, '\n')
    end
    val = open(joinpath(directory, "stream"), "w") do io
        d = CellTextDisplay(io)
        pushdisplay(d)
        try
            redirect_stdio(stdout=io, stderr=io) do
                source = repeat("\n", line) * code
                started = Base.time_ns()
                try
                    Base.invokelatest(Base.include_string, REPL.softscope, mod, source, file)
                finally
                    elapsed = Base.time_ns() - started
                    open(output -> print(output, elapsed), joinpath(directory, "elapsed"), "w")
                end
            end
        finally
            popdisplay(d)
        end
    end
    if val !== nothing && !REPL.ends_with_semicolon(code)
        if isplot(val)
            Base.invokelatest(display, val)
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
