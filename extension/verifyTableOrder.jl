using Test
using Dates
include("variables.jl")
using .VariableInspector: table_order

filterby(i, kind, params=nothing; condition="and") =
    Dict{String,Any}("column_schema" => Dict("column_index" => i), "filter_type" => kind,
                     "params" => params, "condition" => condition)
compare(i, op, value; kwargs...) = filterby(i, "compare", Dict("op"=>op, "value"=>value); kwargs...)
key(i, ascending=true) = Dict{String,Any}("column_index"=>i, "ascending"=>ascending)
sortview(cols, filters=[], keys=[]) = table_order(length(first(cols)), i -> cols[i+1], filters, keys)

@testset "Filtering and row order" begin
    claims = (Union{Missing,Int}[12, 3, missing, 12, 12],
              ["North", "East", "South", "", "North"], BitVector([1, 0, 0, 1, 1]))
    original = deepcopy(claims)
    @test sortview(claims) === 1:5
    @test sortview(claims, [], [key(0)]) == [2, 1, 4, 5, 3]
    @test sortview(claims, [], [key(0, false), key(1)]) == [4, 1, 5, 2, 3]
    @test sortview(claims, [compare(0, ">", "3.5")], [key(1)]) == [4, 1, 5]
    @test sortview(claims, [filterby(0, "is_null")]) == [3]
    @test sortview(claims, [filterby(0, "not_null")]) == [1, 2, 4, 5]
    @test sortview(claims, [filterby(2, "is_true"), filterby(1, "not_empty")]) == [1, 5]
    @test sortview(claims, [filterby(2, "is_false"), filterby(1, "is_empty"; condition="or")]) == [2, 3, 4]
    @test sortview(claims, [filterby(2, "is_false"), compare(0, "=", "12"; condition="or"),
                            compare(1, "!=", "North")]) == [2, 3, 4]
    range = Dict("left_value"=>"12", "right_value"=>"15")
    @test sortview(claims, [filterby(0, "between", range)]) == [1, 4, 5]
    @test sortview(claims, [filterby(0, "not_between", range)]) == [2]
    members = Dict{String,Any}("values"=>["North", "East"], "inclusive"=>true)
    @test sortview(claims, [filterby(1, "set_membership", members)]) == [1, 2, 5]
    members["inclusive"] = false
    @test sortview(claims, [filterby(1, "set_membership", members)]) == [3, 4]
    search(method, term, sensitive=false) = filterby(1, "search",
        Dict{String,Any}("term"=>term, "case_sensitive"=>sensitive, "search_type"=>method))
    @test sortview(claims, [search("contains", "OR")]) == [1, 5]
    @test sortview(claims, [search("not_contains", "or")]) == [2, 3, 4]
    @test sortview(claims, [search("contains", ".*")]) == []
    @test sortview(claims, [search("starts_with", "n", true)]) == []
    @test sortview(claims, [search("ends_with", "th")]) == [1, 3, 5]
    @test_throws ArgumentError sortview(claims, [search("regex_match", ".+")])
    @test_throws ArgumentError sortview(claims, [compare(0, "=", "1; error()")])
    @test_throws ArgumentError sortview(claims, [compare(0, "invalid", "1")])
    @test_throws ArgumentError sortview(claims, [Dict("filter_type"=>"global_search")])
    @test_throws ArgumentError sortview(claims, [], [key(3)])
    @test isequal(claims, original)
end

struct UnsafeValue end
Base.isless(::UnsafeValue, ::UnsafeValue) = error("Unexpected custom comparison")
Base.show(::IO, ::UnsafeValue) = error("Unexpected custom display")

@testset "Typed and mixed data" begin
    numbers = [NaN, 0.0, Inf, -Inf, 2.5]
    @test sortview((numbers,), [], [key(0, false)]) == [3, 5, 2, 4, 1]
    @test sortview((numbers,), [filterby(0, "is_null")]) == [1]
    @test sortview(([2^53+1, 2^53],), [compare(0, "=", string(2^53+1))]) == [1]
    @test sortview(([typemax(UInt128), 1],), [compare(0, ">=", string(typemax(UInt128)))]) == [1]
    @test sortview(([Date(2026, 2), Date(2025)],), [compare(0, "<", "2026-01-01")]) == [2]
    @test sortview(([DateTime(2026, 2)],), [compare(0, "=", "2026-02-01 00:00:00")]) == [1]
    @test sortview(([Time(12)],), [compare(0, "<=", "12:00")]) == [1]
    @test sortview(([:East, :South],), [compare(0, "=", "East")]) == [1]
    mat = Any[2 "A"; 10 "B"; nothing "C"]
    @test table_order(3, j -> view(mat, :, j+1), [], [key(0, false)]) == [2, 1, 3]
    @test sortview((Vector{String}(undef, 2),), [filterby(0, "is_null")]) == [1, 2]
    @test sortview((Int[],), [compare(0, "=", "1")], [key(0)]) == []
    @test_throws ArgumentError sortview((Any[UnsafeValue(), UnsafeValue()],), [], [key(0)])
end

@testset "Full-column operations beyond the viewport" begin
    data = reshape(collect(100_000:-1:1), :, 1)
    rows = table_order(size(data,1), j -> view(data, :, j+1), [compare(0, "<=", "50000")], [key(0)])
    @test rows == 100_000:-1:50_001
    @test data[1, 1] == 100_000
end
