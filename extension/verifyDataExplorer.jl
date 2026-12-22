using Test
include("cellCapture.jl")
const Capture = JuliaScriptCellCaptureV6
Base.include(Capture, joinpath(@__DIR__, "variables.jl"))
const Inspector = Capture.VariableInspector

module TablesDemo
    scenarios = [101 600 400; 102 1200 1900; 103 850 0; 104 1450 720; 105 950 1100]
    records = (matrix = scenarios,)
    special = Any[missing nothing NaN Inf -Inf UInt64(2)^60 "林,\"α\"" true]
    big = reshape(collect(1:2_000_000), 100_000, 20)
    wide = reshape(collect(1:80), 2, 40)
    amounts = reshape([9471.304530701671], 1, 1)
    empty = zeros(0,3)
    flags = BitMatrix([true false; false true])
end

function query(name; filters=[], sort=[], offset=0, left=0)
    Dict{String,Any}("id" => "viewer", "table" => [name], "filters" => filters,
        "sort_keys" => sort, "left" => left, "offset" => offset)
end
page(q) = Capture.workspace_result(TablesDemo, q)
sortby(i, asc=true) = [Dict{String,Any}("column_index"=>i, "ascending"=>asc)]
above(i, amount) = [Dict{String,Any}("filter_type"=>"compare", "column_schema"=>Dict("column_index"=>i),
    "condition"=>"and", "params"=>Dict("op"=>">","value"=>string(amount)))]
function selection(kind; kwargs...)
    Dict("kind"=>kind, "selection"=>Dict(String(k)=>v for (k,v) in kwargs))
end

@testset "Bounded Data Explorer pages" begin
    q = query("big"; sort=sortby(0,false), filters=above(0,100))
    first = page(q)
    @test first.selected == 99_900
    @test length(first.data) == 20
    @test sum(length, first.data) <= 4096
    @test first.rows[1] == 100_000
    @test first.data[20][1] == "2000000"
    last = page(merge(q, Dict("offset"=>99_899)))
    @test last.rows == [101]
    @test last.data[20] == ["1900101"]
    @test TablesDemo.big[1,1] == 1
    @test page(query("wide"; left=32)).data[end] == ["79", "80"]
    @test page(query("empty")).selected == 0
    @test page(query("flags"; sort=sortby(0))).data[1] == ["false", "true"]
    @test page(merge(query("records"), Dict("table"=>["records", "matrix"]))).num_columns == 3
    @test page(query("missing_table")).unavailable
    @test page(query("records")).unavailable
    @test page(query("scenarios"; sort=sortby(3))).error isa String
end

@testset "Display, column counts and copying" begin
    single = selection("single_cell"; row_index=0, column_index=0)
    raw = page(merge(query("amounts"), Dict("selection"=>single, "format"=>"tsv")))
    @test raw.data == string(TablesDemo.amounts[1,1])
    q = query("special")
    @test first.(page(q).data) == Any[1, 4, 2, 10, 11, "1152921504606846976", "林,\"α\"", "true"]
    @test page(merge(q,Dict("profiles"=>[0,1,2,3,4,5,6,7]))).counts == [1,1,1,0,0,0,0,0]
    exportq = merge(q, Dict("selection"=>selection("column_indices"; indices=[6,7]), "format"=>"csv"))
    @test page(exportq).data == "V7,V8\n\"林,\"\"α\"\"\",true"
    exportq["selection"] = selection("single_cell"; row_index=0, column_index=6)
    @test page(exportq).data == "林,\"α\""
    q = query("scenarios"; filters=above(1,900),sort=sortby(2))
    @test page(q).rows == [4,5,2]
    q["format"] = "tsv"
    q["selection"] = selection("cell_range"; first_row_index=0, last_row_index=1, first_column_index=0, last_column_index=1)
    @test page(q).data == "V1\tV2\n104\t1450\n105\t950"
end

@testset "Refresh against live bindings" begin
    q = query("scenarios"; filters=above(1,900),sort=sortby(2))
    q["schema_key"] = page(q).schema_key
    watch = Dict("watch"=>[], "tables"=>[q])
    TablesDemo.scenarios[2,3] = 650
    @test only(page(watch).tables).rows == [2,4,5]
    TablesDemo.scenarios = [1 2; 3 4]
    @test only(page(watch).tables).rows == [1,2]
    @test only(page(watch).tables).schema_key != q["schema_key"]
    TablesDemo.scenarios = 1
    @test only(page(watch).tables).unavailable
    @test isempty(Inspector.table_orders)
end

if Base.find_package("DataFrames") !== nothing
    @eval TablesDemo using DataFrames
    @eval TablesDemo claims = DataFrame(region=["North","South","East"], paid=Union{Missing,Int}[2,missing,1])
    @testset "DataFrame" begin
        q = query("claims"; sort=sortby(1))
        df = page(q)
        @test [c.column_name for c in df.schema] == ["region","paid"]
        @test [c.type_display for c in df.schema] == ["string","integer"]
        @test df.data[1] == ["East","North","South"]
        @test df.data[2] == Any["1","2",1]
        @test page(merge(q,Dict("profiles"=>[1]))).counts == [1]
        @test TablesDemo.claims.region == ["North","South","East"]
    end
end
