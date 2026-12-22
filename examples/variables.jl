# %% Base case
# Expand rates in Variables, then run the next cell to see the second entry change.
premium = 1_000
rate = 0.03
rates = [0.01, 0.02, 0.03]
policy = (currency = "USD", years = 1, rates = rates)
discount(amount, r) = round(amount / (1 + r); digits = 2)
base = discount(premium, rate)

# %% Stress scenario
rate = 0.05
rates[2] = rate
premium = 1_250
stress = discount(premium, rate)

# %%> Compare scenarios
# Each row contains the premium and its present value.
comparison = [1_000 base; premium stress]
change = round(stress - base; digits = 2)
