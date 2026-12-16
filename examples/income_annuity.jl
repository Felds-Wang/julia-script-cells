# %% Fixed-term annuity
payment = 1_000
years = 10
present_value(rate) = sum(payment / (1 + rate)^t for t in 1:years)
println("10 annual payments of ", payment, ", paid at year-end")

# %%> Base rate
base = present_value(0.03)
round(base; digits = 2)

# %%> Higher discount rate
stress = present_value(0.05)
round(stress - base; digits = 2)

# %%> Compare discount rates
using Printf
rates = 0.01:0.005:0.08
for rate in rates
    @printf("%4.1f%%    %8.2f\n", 100 * rate, present_value(rate))
end

# %% Rate sensitivity
using PlotlyBase
curve = scatter(x = 100 .* rates, y = present_value.(rates), mode = "lines+markers")
Plot(curve, Layout(title = "Value of 10 annual payments",
                   xaxis_title = "Discount rate (%)",
                   yaxis_title = "Present value"))
