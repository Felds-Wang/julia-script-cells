# %% Payment scenarios
# Double-click scenarios in Variables. Each row is [policy, premium, claim].
scenarios = [101  600  400;
             102 1200 1900;
             103  850    0;
             104 1450  720;
             105  950 1100]

# %% Claims register
# Requires DataFrames in your active Julia environment.
# Double-click claims. Filter premium > 900, then sort by claim.
using DataFrames
claims = DataFrame(policy = scenarios[:, 1],
                   region = ["East", "West", "East", "West", "North"],
                   premium = scenarios[:, 2],
                   claim = Union{Missing, Int}[400, 1900, missing, 720, 1100],
                   settled = [true, false, false, true, true])

# %% Adjust the reserve
# Run this cell again with the table open. The filtered rows update in place.
claims.claim[2] -= 100
claims[2, :]
