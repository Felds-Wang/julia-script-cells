using Test
include("variables.jl")

module Demo
using Printf
import Random
seed = 10
rates = Float64[0.01, 0.02, 0.03]
interest(x) = x * seed
struct Scenario
    name::String
    rates::Vector{Float64}
end
policy = Scenario("base", rates)
assumptions = (years = 3, policy = policy)
records = Dict("contract" => assumptions)
stress = [0.01 0.02; 0.03 0.04]
flag = true
unavailable = missing
notes = "π \u4e2d\u6587\n\t\"Quoted\""
weird = Symbol("a:b")
empty_array = Int[]
large = 1:1_000_000_000
partial = Vector{String}(undef, 2)
partial[2] = "ok"
self = Dict{Symbol, Any}()
self[:self] = self
struct Custom
    a::Int
end
show_calls = 0
Base.show(io::IO, ::Custom) = (global show_calls += 1; error("Do not display"))
Base.show(io::IO, ::Type{Custom}) = (global show_calls += 1; error("Do not display type"))
Base.getproperty(::Custom, ::Symbol) = error("Do not call getproperty")
example = Custom(3)
examples = [example]
end

rows(path...) = variable_rows(Demo, collect(path))
root() = Dict(r.access_key => r for r in rows())

@testset "Julia Variables" begin
    initial = root()
    @test all(k -> !haskey(initial, k), ["Printf", "Random", "Demo", "eval", "include", "Base", "Core"])
    @test initial["interest"].kind == "function"
    @test initial["Scenario"].kind == "class"
    @test initial["unavailable"].display_value == "missing"
    @test initial["flag"].kind == "boolean"
    @test initial["rates"].display_type == "Vector{Float64}"
    @test initial["rates"].length == 3
    @test initial["rates"].size == 3 * sizeof(Float64)
    @test initial["stress"].kind == "table"
    @test initial["stress"].display_value == "2×2 [0.01 0.02; 0.03 0.04]"
    @test variable_copy(Demo, ["stress"]) == "[0.01 0.02; 0.03 0.04]"
    @test rows("stress")[3].display_name == "[1, 2]"
    @test variable_copy(Demo, ["stress", "3"]) == "0.02"
    @test variable_copy(Demo, ["notes"]) == Demo.notes
    @test variable_copy(Demo, ["policy", "name"]) == "base"
    @test variable_copy(Demo, ["records", only(rows("records")).access_key, "policy", "rates", "2"]) == "0.02"
    @test !initial["empty_array"].has_children
    @test initial["large"].length == 1_000_000_000
    @test initial["large"].is_truncated
    @test length(rows("large")) == 100
    @test only(rows("partial")).access_key == "2"
    @test only(rows("self", ":self")).access_key == ":self"
    @test only(rows("example")).display_value == "3"
    @test initial["examples"].display_type == "Vector{Custom}"
    @test Demo.show_calls == 0
    @test_throws ArgumentError rows("missing_field")
    @test_throws ArgumentError rows("rates", "1; error()")
    @test_throws ArgumentError rows("ans")
    Demo.seed = 22
    Demo.rates[2] = 0.06
    current = root()
    @test current["seed"].display_value == "22"
    @test current["seed"].fingerprint != initial["seed"].fingerprint
    @test current["rates"].fingerprint != initial["rates"].fingerprint
    @test current["policy"].fingerprint != initial["policy"].fingerprint
    @test current["stress"].fingerprint == initial["stress"].fingerprint
    @test variable_copy(Demo, ["rates", "2"]) == "0.06"
end

if Base.find_package("DataFrames") !== nothing
    @eval Demo using DataFrames
    @eval Demo frame = DataFrame(year = [1, 2, 3], value = [1.0, 2.0, 3.0])
    @testset "DataFrames" begin
        frame = root()["frame"]
        @test frame.display_value == "3 rows × 2 columns"
        @test frame.kind == "table"
        @test [r.access_key for r in rows("frame")] == ["year", "value"]
        @test variable_copy(Demo, ["frame", "value", "2"]) == "2.0"
        Demo.frame.value[2] = 2.5
        @test root()["frame"].fingerprint != frame.fingerprint
    end
end
