# Gramstat read-only API

`cmd/gramstat-api` serves prepared ClickHouse statistics over HTTP for the
Gramstat dashboard.

## HTTP contract

- `GET /api/v2/dashboard?from=2019-11-15&to=2026-08-16`: UTC `[from,to)`,
  the same 3660-day bound as v1. `schemaVersion: 3` returns compact `chain` and
  `rounds`, plus `activity` columns sharing one `dates` axis. Activity includes
  complete boundary calendar months, capped at tomorrow UTC. Its `metrics`
  vectors contain exact `values`, nullable `amounts`, `partial` flags and optional
   categorical `breakdown` vectors; Stars has `total`, `known`, `unknown`, `partial` vectors.
  Missing rows are null, observed zeros remain zero. `monthly_` metrics are the
  independently prepared unique-address counts. The UI slices Daily to the
  selected range and calculates Monthly from the prefetched months with the same
  adapters as v1, without a second request or summing daily distinct users.
- `GET /api/v2/activity` and `GET /api/v2/rounds` take the same `from` and `to`.
  Each returns just its named field from the v2 dashboard plus the common metadata,
  querying only that field's sources. The UI uses `/api/v1/chain` independently
  for daily chain charts, including Transactions.

All data routes support `Accept: application/vnd.gramstat.columns.v1` for the
lossless **GSC1** binary representation, and `Accept-Encoding: gzip`. Without the
binary Accept header, responses remain JSON (v1 contracts are unchanged).
Representations are cached separately and advertise `Vary: Accept, Accept-Encoding`.
`Server-Timing: prepare` reports server preparation/cache time, excluding download.

### Total actions

`actions_total_v1` is an additive daily metric. `value` is the exact total and
`breakdown` maps each included action type to its exact count (integer strings).
Successful operations are counted only when they have no ancestor in the frozen
included-type registry. Technical calls, deployments, unknown types, validator
elections and technical wrappers are excluded. Existing transfer metrics retain
their independent nesting rules and must not be summed to reconstruct this total.

The UI validates the total against the complete breakdown, groups types into
categories and filters locally. `excludeActions=renew_dns,change_dns` preserves
excluded types in shareable UI URLs. Without this parameter Small GRAM transfers
are hidden by default; `excludeActions=` explicitly shows all types. Total follows the visible stack. Filtering
does not restore children suppressed by included ancestors. Missing source days
remain unknown; missing types within a prepared day are zero. Monthly totals
sum covered daily counts exactly. Historical reclassification outside the normal
refresh window currently requires an explicit aggregator rebuild.

Two additive `daily_metrics` rows provide transfer details. Each carries the
parent count and a complete three-key `breakdown`, including explicit zeroes:

| Metric | Parent | Keys |
|---|---|---|
| `jetton_transfer_assets_v1` | `jetton_transfers` (includes nested transfers) | `usdt`, `others`, `unknown` (missing master) |
| `action_gram_transfer_sizes_v1` | `actions_total_v1.breakdown.ton_transfer` (after ancestor exclusion) | `small`, `ge_one`, `unknown` (missing value) |

USDT uses the canonical mainnet master, not a symbol. GRAM amounts use exact
nanograms: `small` is below 1,000,000,000; equality belongs to `ge_one`.
The new rows are not additional actions. An absent split leaves the parent
available; an observed unknown is not assigned to Others or Small. Monthly
buckets sum the covered UTC days. The old `excludeActions=ton_transfer` URL
continues to hide the whole GRAM family.

### GSC1 transport

Four ASCII magic bytes `GSC1` precede one recursively encoded value. Lengths are
unsigned base-128 varints; text is UTF-8 preceded by its byte length. Tags:

| Tag | Encoding |
| --- | --- |
| 0 / 1 / 2 | null / false / true |
| 3 | little-endian float64 (JSON floating-point values and safe scalar numbers) |
| 4 | text |
| 5 | array length, recursively encoded items |
| 6 | object key count, text key / value pairs |
| 7 | table row count, column count, text key / encoded column-array pairs |
| 8 | absent object property (distinct from null) |
| 9 | vector length, number/string kind byte, width byte, mask-present byte, optional mask, packed integers |
| 10 | vector length and one repeated scalar value |
| 11 | number sequence length, start and step varints |
| 12 | date sequence length, axis-kind byte (UTC day=0, calendar month=1), start and step varints |

Integer widths are chosen from 1, 2, 4, 8 or 16 bytes after inspecting the entire
vector. Kind 0 restores JSON numbers; kind 1 restores integer strings. Values are
unsigned little-endian. The optional bitmap uses two bits per position, low bits
first: 0=value, 1=null, 2=absent; no integer bytes are stored for null/absent
positions. Numeric strings are restored through BigInt to exact strings in JS;
money never passes through Number. Non-integer strings retain their original
text, including fractional zeros. Unsafe unquoted integer tokens are rejected.
Date-axis starts are Unix days or `year * 12 + month - 1`. The reference decoder
is `ui/wire.mjs`; cross-language tests compare Go encoding with this decoder.

### Legacy routes

- `GET /api/health`: process liveness (not data freshness).
- `GET /api/v1/coverage`: observed first/last day and latest calculation time per
  source. These bounds do not certify gap-free ingestion.
- `GET /api/v1/dashboard?from=2019-11-15&to=2026-10-28`: UTC `[from,to)`, 1–3660 days.
  `chain`, `daily`, `stars`, `rounds` arrays in a `schemaVersion: 2` response.
  All prepared daily Activity observations are retained across the full history.
- `GET /api/v1/activity?from=2026-10-01&to=2026-11-10`: the same date limits,
  returning only prepared `daily` and `stars` data (`chain` and `rounds` are empty).
  Monthly UI requests cover whole UTC calendar months, capped at tomorrow UTC.
  Additive counts/amounts are summed exactly from all available days; a missing day
  leaves the monthly value unknown. Current partial months are marked. Unique
  addresses use `monthly_jetton_senders`, `monthly_jetton_receivers`,
  `monthly_nft_senders`, `monthly_nft_receivers`, and `monthly_swaps_users` rows
  keyed by month start, prepared by the aggregator directly from source actions.
  Daily distinct counts are never summed to estimate monthly distinct addresses.
- `GET /api/v1/chain?from=2019-11-15&to=2026-11-01`: UTC `[from,to)`, up to
  3660 days. Returns `chain` and `period`, with one prepared row per day for fees,
  issuance, burning and transactions. Daily values are not downsampled.
- `GET /api/v1/validators?from=2019-11-15&to=2026-11-01`: UTC `[from,to)`, up to
  3660 days. Returns `rounds` and `period`, with elected validator counts for every
  prepared round overlapping the interval. Geography is not included. Round
  timestamps and partial-coverage flags are retained; counts are not downsampled.
- `GET /api/v1/locations?round=<utime_since>`: selected round's coordinate points,
  coverage, cutoff and update timestamp. No raw IP, ADNL or internal record IDs.
- `GET /api/v1/locations?at=<Unix-second>`: latest prepared location snapshot
  whose exclusive cutoff is at most `at + 1`. `at` is the inclusive selected
  end second, no later than today UTC; use exactly one of `at` or `round`.
  Both variants return `locations`, including the round's `utime_until`.
  Roster, config hash and round interval must match. The map displays the actual
  snapshot time and coverage, not an interpolated position at an arbitrary second.
  Missing snapshots return an empty array; unlocated snapshots retain unknown counts.
- `GET /api/v1/supply?from=2024-08-01T00:00:00Z&to=2024-08-02T00:00:00Z&maxPoints=800`:
  RFC3339 timestamps, exclusive `to`, second precision, up to ten years.
  `maxPoints` defaults to 800 (100–2000). Returns `points` with `utime`, `mc_seqno`
  and exact nullable `supply_nanoton`, plus `intervalSeconds` and `resolution`.
  An interval of 0 means every MC; multiple MCs can have the same Unix second.
  Short windows (at most 48 hours) use bounded MC reads and an opening burn
  checkpoint; larger windows select last observations from hourly checkpoints.
  The actual time/MC of each observation is retained, including NULL final values.
- `GET /api/v1/inflation?from=2024-08-01T00:00:00Z&to=2024-08-02T00:00:00Z&maxPoints=800`:
  the same timestamp and point-budget contract. Reads prepared hourly observations
  of `(minted_24h - burned_24h) / supply × 365 × 100` percent. The calculation
  window is always 86400 seconds; downsampling never changes it. Returns
  `annualized_percent` as a signed decimal string (NULL when unknown), exact input
  nanoGRAM strings, `window_from`, `supply_utime`, and `supply_mc`. Points are stamped
  at closed UTC-hour boundaries; supply is the last MC observation before that
  boundary. Responses include `windowSeconds: 86400` and `annualizationDays: 365`.
- `GET /api/v1/accounts?from=2024-08-01T00:00:00Z&to=2024-08-02T00:00:00Z&maxPoints=800`:
  the same timestamp/point-budget contract. Each point includes `utime`, `mc_seqno`,
  and exact integer strings `total`, `active`, `uninit`, `frozen`. Counts include
  all existing accounts, not just wallets. Deleted accounts are excluded. Hourly
  checkpoints contain a verified opening-state baseline plus all preceding deltas;
  short intervals use bounded per-MC delta reads. Missing coverage produces an
  error or no observations, not a zero opening balance.

- `GET /api/v1/wallets?from=2024-08-01T00:00:00Z&to=2024-08-02T00:00:00Z&maxPoints=800`:
  the same timestamp contract. Returns `activated`, `activations`, `active`, each
  with `points` (`utime`, exact integer-string `value`, and MC for cumulative
  points) and `intervalSeconds`. Cumulative points obey the budget and preserve
   same-second MCs at interval 0. `activity=hourly|daily|monthly` selects a fixed
   window; default `daily`. Hourly uses 3600-second UTC buckets, daily 86400.
   Monthly returns one exact unique count per complete UTC calendar month,
   requiring all 28–31 days certified. Each point's `utime` is month start and
   `end_utime` is next month start (exclusive). `calendarMonths=true` marks this
   variable-length calendar window; `intervalSeconds` and `windowSeconds` are 0.
   `active.coverageDays` contains month-start dates in this mode. Other modes use
   fixed `windowSeconds` and `intervalSeconds` and daily coverage dates.
   Wide hourly views select the last exact hourly observation in each display bin,
   never sum or union hours: `sampleStepSeconds` reports this sampling stride.
   Sampled hourly responses also include `active.average` with exact integer-string
   `sum` and integer `count` across every covered hour, so the displayed mean is
   independent of plot sampling. Missing hours are excluded rather than zeroed.
   Daily/monthly activity and activations retain all buckets beyond the target
    point budget. Boundary buckets are whole aligned intervals. Root `coverageDays`
    identifies certified closed days; each dataset's `coverageDays` can additionally
    include its verified live coverage. `registry` identifies the frozen code registry.
    Cumulative activations read the committed `wallet_activation_stream` MC prefix
    and its hour/day checkpoints alongside closed-day publications. MC ties and
    integer-string precision are preserved. Uncommitted points/checkpoints are
    excluded, and a certified closed day supersedes its streamed points.
    Sub-hour cumulative views read raw MC points in bounded UTC-day slices,
    reusing the same captured publications and live MC watermark. The API joins
    their exact samples into one response without reducing resolution or raising
    the per-query read limit; hour/day checkpoint views keep their direct read.
    Current daily activations come from `wallet_activation_stream_state`, with
    `end_utime` and `is_partial`; their UTC day uses transaction time, not MC time.
    Grant SELECT on all three stream tables to the API role.
    Hourly/daily active-wallet points also carry exclusive `end_utime` and
    `is_partial`. The current hour/day ends at the certified shard-time horizon,
    and future buckets are absent. `active.coverageDays` is independent of
    closed-day activation coverage. Sampled `active.average.partial` preserves
    the partial-hour flag. The UI reports hourly coverage in hours, not days.
    Active series select one committed run per day from `wallet_days` and
    `wallet_live_days`, preferring the furthest certified cutoff. The API role
    needs SELECT on `gramstat.wallet_live_days`; raw messages are never read by
    the API. Current-day publication cannot certify a complete calendar month.
    Monthly counts
   retain all contributing verified day versions in `wallet_months`.
   The API role needs SELECT on that scalar table. Unverified preparations are
  excluded and missing days are gaps. The source epoch is fixed server-side;
  clients cannot select arbitrary databases, registries or run IDs.

GET and HEAD only. Unknown/repeated parameters, invalid dates and future days are
rejected before querying the source. Read failures return a generic 503; SQL and
internal error details stay in server logs. Missing records are empty arrays,
unknown values remain NULL. Integer money and 64-bit counters are decimal strings.
Only UI plot coordinates are converted to floating point; exact monetary strings
remain available in tooltips.

Count and geography snapshots join only when their roster digest and #34 hash
match. A stale geography snapshot never attaches to a changed roster. Round
timestamps are preserved rather than assigned to UTC daily buckets.

## Sources

The API reads these prepared tables:

```
gramstat.chain_daily_full
gramstat.supply_hourly
gramstat.inflation_hourly
gramstat.accounts_hourly
gramstat.daily_metrics
gramstat.telegram_stars_daily
gramstat.validator_rounds
gramstat.validator_geo_rounds
gramstat.validator_stake_rounds
```

`chain_daily_full` contains daily transactions, fees, issuance, burning and supply.
`supply_hourly` contains UTC-hour MC boundaries, opening/closing cumulative burned
amounts, and the corrected last-MC supply. Coverage also reports the `supply`
source with `first_utime` and `last_utime`. The Supply reader has SELECT access to
indexed `blocks` for short intervals; it bounds reads by MC primary-key ranges.
`daily_metrics` contains action counts and amounts; `telegram_stars_daily` provides
Stars purchase totals. The validator tables contain round-level rosters and
geographical observations.

Validator responses also contain `submitted_nanogram`, `selected_nanogram` and
`remaining_nanogram`: nullable exact integer strings for the three stages of
one election. They are aligned to its validation round, with `election_id`,
`unfreeze_utime` and `stake_status` retaining the stage context. Remaining is
principal immediately before release, after fines and **without rewards**.
Stake snapshots join only matching verified intervals, config hashes and rosters.
Each line can have different historical coverage; missing final results remain
NULL even for closed rounds. The API role requires SELECT on the new table.
`reward_nanogram` is the separately recorded accumulated election reward before
distribution, from the same verified release result. It excludes principal and
is plotted as lower-panel bars with a right-hand GRAM axis. It is not an APR or
a claim about final per-holder credits after rounding and banned positions.

`apr_percent` is the prepared, nullable decimal percentage string (up to 12 decimal
places), not an APY. Formula: `reward_nanogram / selected_nanogram *
31,536,000 / apr_cycle_seconds * 100`. The cycle comprises this round and its
immediate successor, using their verified intervals; `apr_next_utime_until`
identifies its end. Both rounds must be complete, with no gap or overlap, the
selected principal must be positive, and a verified release reward must exist.
A known zero reward yields zero APR; missing inputs yield NULL with `apr_status`.
The API rechecks both interval proofs, including the successor outside the
requested date range, and hides stale APR after corrections. This is gross reward
APR relative to selected capital, without reinvestment, pool fee deductions or
subtraction of lost principal. It is not an individual depositor's realized yield.

Round responses also expose `stake_change_*` fields for comparisons with `n−2`:
`previous` (the earlier round start), `previous_holders`, `current_holders`,
`matched`, `new`, `exited`, and five mutually exclusive counts: `near_reward`,
`below_reward`, `above_reward`, `unchanged`, `decreased`. Counts are nullable UInt32
JSON numbers; known zeros stay zero. The five counts sum to `matched`; `status`
must be `complete` to plot percentages. Holder addresses combine all their keys;
new/exited addresses are not in the denominator. This describes stake changes,
not proven reinvestment. A positive change is near the old proportional reward
within the greater of 2% or 5 GRAM. Unchanged/decreased take precedence.

Both predecessor intervals and their config/roster proofs are checked even when
outside the requested window. Missing mappings, unreconciled penalty allocation,
late releases or gaps leave unknown points. The API reads only the prepared
`gramstat.validator_stake_changes` table (grant SELECT to its read-only role).

### Total Stake Locked

`rounds` and `validators` project the prepared
`gramstat.validator_stake_locked_rounds` table (the API role needs SELECT).
`locked_total_nanogram`, `locked_telegram_nanogram`, `locked_pools_nanogram`,
`locked_others_nanogram` and `locked_previous_selected_nanogram` are nullable
exact decimal strings. `locked_pool_breakdown` maps protocol/`-like` labels to
exact decimal strings. `locked_previous` identifies the adjacent prior round;
coverage fields are `locked_positions`, `locked_typed_positions`,
`locked_isp_observed_positions`, `locked_data_through`, `locked_is_partial`,
and `locked_status`.

Both config/roster proofs, adjacency, previous-round completion and both selected
principal snapshots are rechecked at read time. Source corrections suppress stale
totals until aggregation catches up. No member arrays, raw IPs or internal evidence
record IDs are returned. Long round reads use at most 732-day chunks within the
existing source result budget; a round crossing a chunk boundary appears once.

The UI replaces Telegram share / Liquid staking share with **Total Stake Locked**:
stepped areas for Telegram, each protocol/`-like` entry in `locked_pool_breakdown`,
and Others, plus an independent Total line. `Telegram Liquid Staking` is a pool
entry. Its verified positions are excluded from `locked_telegram_nanogram`,
which uses the Telegram Messenger ISP attribution. Confirmed protocol names and
unconfirmed `-like` categories have separate colors, legend controls and exact
tooltip rows. Their sum must match `locked_pools_nanogram`; the aggregate is not
added as another layer. An absent label in a reconciled breakdown is zero;
missing or unreconciled breakdowns stay unknown. IDs and colors stay stable
across date ranges. The line preserves known total history when the breakdown is unavailable;
it is never added into the stack. Tooltip money, including the total and pool-type
breakdown, is formatted directly from exact decimal strings. Hiding series does
not renormalize amounts. **Verified staking contracts** opens an in-page dialog
with checked pool/treasury addresses, staking-contract code hashes and expandable
holder addresses. The dialog loads `GET /api/v1/staking-contracts` on demand;
there is no source-controlled holder list or generated registry module.
The agreed three-paragraph description highlights **total capital committed to
staking** and italicizes *yet* in the unconfirmed-affiliation definition.

`/api/v1/staking-contracts` accepts no parameters and returns `staking_contracts`
groups with `protocol`, `pool`, `codeHash`, sorted unique `holders`, and UTC
`lastCheckedAt`. It reads only `gramstat.validator_stake_affiliations FINAL`
(grant SELECT to the API role), selecting confirmed `account-identity-v3`
observations. That verification includes local Hipo StateInit address derivation
in the aggregator. Responses use the same bounded cache as the chart endpoints;
requests never trigger archive RPC calls. Raw account responses and internal
verification evidence are not exposed.

The `chain` coverage row also exposes nullable `last_complete_day`, the latest
UTC day with `is_partial = 0`. Ranges with **Only complete daily periods** enabled
end no later than this day's end. Otherwise, `Last…` presets, including the
default **Last 180 days**, include the latest indexed second.

UI theme colors use TON blue (`#0098EA`) and the current official `ton.org`
dark UI palette: background `#10161F`, surface `#101B2A`, accent `#1EAEFB`,
text `#D9E6F2`, muted `#93A5B8`, and border `#364459` (verified from
`https://ton.org/_astro/global.vqBiqSff.css`). The light theme adapts these to
white surfaces; auxiliary chart categories retain distinct semantic colors.

Each source can have different coverage and update times. Use `/api/v1/coverage`
and the timestamps and partial flags on individual records. Bounded chain datasets
can have partial edge days because shard generation timestamps can straddle the
including-MC bounds. Missing monetary inputs remain NULL.
Supply uses the last masterchain block of each UTC day; its own timestamp is
returned. Before mainnet MC 103190382, the value is the stored global balance
minus cumulative masterchain burning through that block. From that block onward,
the stored balance already accounts for burning. Missing balances or an incomplete
required burn prefix remain NULL; the last non-NULL balance is not used as a fallback.

Absolute account and token counts require complete historical coverage; wallet
activity also depends on prior wallet deployments. Unavailable metrics display
their missing prerequisites in the UI.

## DEX volume

`dex_volume_gram_v7` is a prepared daily activity row. The UTC day is the
masterchain completion date of the trace, so one route cannot be split at
midnight. `value` is the number of priced recognized routes, `amount_nanoton`
their total in integer nanograms (null if nothing could be valued and
coverage is incomplete). `breakdown` holds `priced:<venue>`, `unpriced:<venue>`,
and `gram:<venue>` plus `nano:<venue>` (whole GRAM and a remainder below 1e9).
`ambiguous` counts unresolved instructions or traces; `is_partial` includes
missing quotes and ambiguous funding. Categories are `stonfi`, `dedust`,
`tonco`, `coffee`, `multiple`, and `other`. Sums are for priced volume only;
a missing daily publication is not a zero day. Monthly sums require every
closed day in the bucket. The current UTC day is not published.

Use the actual GRAM (including supported pTON) or canonical USDT transferred
at a route boundary, in that order; if both boundaries use the same unit,
take the input. Otherwise use a confirmed GRAM or USDT transfer covering the
whole route, including all successful branches, once. USDT uses the preceding
closed minute's GRAM/USDT rate. `intermediate` counts routes valued this way
between steps. As a last resort, estimate the output token, then the input
token, using only quotes from closed minutes before execution. For either side
the estimate must not exceed 20% of the full TVL (`tvl_quote`) recorded with
that price: the value of both reserves of the included pools in nanograms.
A missing or invalid TVL makes that side ineligible for a token-price estimate.
This is a size filter, not a simulation of an AMM's execution price. Prefer
prices observed within 15 minutes over older quotes on either side. `carried`
counts routes estimated using the latest still-valid older GRAM quote, without
applying later GRAM/USDT movement or looking past an invalidation.
Round the selected value once per route to a nanogram. During the rebuild use
the highest available version (v7 through v1) per UTC day, never their sum.
V7 also sums proven parallel STON.fi v1/v2 payments once under STON.fi.
For a swap.coffee payout funding STON.fi v2 via a native notification, the
net amount paid by the vault must match the downstream pTON swap input;
the notification's attached gas is not turnover.
Since v5, the aggregator sums disjoint native inputs of a confirmed cross-venue split from the same
payer. For serial steps it checks the asset and funding path, allowing the
next input (or sum of child inputs) to differ by up to 20% of the preceding
output. A direct pTON transfer can link the two holders at opposite ends of
the same message. This tolerance is separate from the 20% quote liquidity limit.
V4 and v5 used 20% of the former `liquidity_quote`; v3 used 1%.
V1 and v2 did not check quote liquidity or intermediate transfers; v1 also
excluded quotes older than 15 minutes.
Internal pool hops are not additional user volume. Megaton Finance is excluded.

## DEX TVL observations

`dex_tvl_gram_v2` values closing STON.fi and DeDust reserves,
in **GRAM**. Each pool uses its last state before the next UTC midnight with
the pair and venue from that same version. Idle reserves carry forward and
are revalued every day. Removed or empty pools are excluded. With
`breakdown.method = 2`, a pool with two funded reserves and exactly one
core asset with a closing quote contributes **twice the value of the core
reserve** instead of the sum of both reserves. This follows the one-core
rule in DefiLlama’s STON.fi/DeDust adapters; our closing prices remain
independent. Membership uses the TON core list at DefiLlama-Adapters
`f36c8ba1` with our native GRAM/pTON aliases. Bridged or staked tokens
require their own prices. If the rule does not apply we sum priced
balances only. Older publications without this method marker never double.

V2 (`breakdown.method = 3`) retains method 2 except for unevenly weighted
constant-product and stable pools. With both sides priced, use their sum
if the non-core closing quote used at least two pools and is corroborated
within 1% by a separate ordinary constant-product pool against GRAM or
canonical USDT. That pool must be unlocked, have an indexed positive spot,
a fee of at most 1%, a snapshot in the last 15 minutes, and each reserve
worth at least the target's core reserve. `<venue>:weighted_full` is the
subset moved from `estimated` to `full`, not an extra value. Otherwise the
existing estimate remains. Pick v2 before v1 per day, including monthly closes.

`value` counts funded pools in scope. `amount_nanoton` is the sum of
valuations, null if there were funded pools but none could be valued.
The breakdown uses `<venue>:full`, `:estimated`, `:partial`, `:none` (disjoint
pool counts). Each of `full`, `estimated`, `partial`, `native` has a
`<kind>_gram` whole part and a `<kind>_nano` remainder. `estimated` is the
whole doubled pool valuation, not an add-on. Add `full`, `estimated` and
`partial`; `native` is the actual GRAM/pTON held, **never doubled or added
again**. Estimates alone do not mark a day partial. Closing quotes
must have positive finite prices and a non-stale observation in the final
15 minutes; canonical USDT uses the final minute's anchor. Multiply raw
jetton reserves by the raw GRAM quote, then round each side to the nearest
nanogram, half up. Month points are closing observations, never sums. History
begins with observed pool states, not chain genesis.

## Deployment

The binary can also serve the UI directly, without a reverse proxy. Build it
after changing frontend assets. For a standalone install, use the base API and
egress units below, the `deploy/standalone/api-egress.nft` template instead of
the proxy template, and `deploy/standalone/preview.conf` as an API service
drop-in named `10-preview.conf`. This serves the embedded UI and API on
loopback port 2007. To enable HTTPS, install the certificate and its matching
key at the paths in `deploy/standalone/https.conf`, install that drop-in as
`20-https.conf` and install `gramstat-https.socket`. Reload systemd, enable
and start the socket, then restart the API. HTTPS uses the systemd-supplied
socket; the service does not need privileges to bind port 443. Use a proxied
IPv4 origin, Full (strict), and HTTP-to-HTTPS redirects at the edge. Restart
the service after certificate renewal. Refresh `internal/origin/cloudflare.txt`
from Cloudflare's published ranges when they change.

Build with Go **1.27.4 or newer** and `go build ./cmd/gramstat-api`. The provided
[systemd unit](../deploy/gramstat-api.service) runs as
an unprivileged `gramstat-api` user, bound to `127.0.0.1:2008`.
Its root-owned mode-0600 `/etc/gramstat-api.env` contains:

```
GRAMSTAT_CH_URL=https://<ClickHouse VPN IP>:8443/
GRAMSTAT_CH_USER=gramstat_api
GRAMSTAT_CH_PASSWORD=<server-managed secret>
```

The TLS certificate must validate against the configured address; install the
internal CA in the system trust store when necessary. Never disable certificate
verification. HTTP is suitable only inside a separately protected transport.

Use a separate ClickHouse user restricted to the single application host IP,
with `readonly=1`, no roles and exactly the grants in
[`clickhouse-api-grants.sql`](../deploy/clickhouse-api-grants.sql). It reads 26
tables in `gramstat`, five columns of `gramstat_full.account_deltas` and six
columns of `mainnet_gramstat_full.blocks`. No database-wide grants are needed.
Apply [`clickhouse-api-settings.sql`](../deploy/clickhouse-api-settings.sql):
8 simultaneous queries, 10 seconds, 2 threads, 256 MiB per query, 1 GiB per user,
2 million rows read, 20,000 result rows and 4 MiB result size. Overflow throws;
the credential cannot relax these settings.
Wallet counts have an interval-first projection so daily queries do not scan
the neighboring minute/hour rows across the full history.
Full-history Activity reads prepared daily rows in at most 366-day batches to
respect these per-query limits, then returns the complete history in one response.

Install the [egress unit](../deploy/gramstat-api-egress.service) and render
[`api-egress.nft`](../deploy/api-egress.nft) into `/etc/gramstat/api-egress.nft`,
substituting the dedicated API UID and the single database IP/port. Validate with
`nft --check -f` before loading. The API unit requires this firewall unit. Only
database connections and replies to nginx on localhost are permitted for this
UID, for both IPv4/IPv6; no DNS or arbitrary loopback outbound access is needed.
Use a literal database address (or a locally pinned `/etc/hosts` name).

The [nginx example](../deploy/nginx.conf) binds port
**2007 only on localhost**. `/` serves the UI,
`/api/` proxies the loopback service. Static paths are allowlisted; historical
snapshots, provenance and repository files are not served. Copy only `index.html`,
`app.mjs`, `catalogue.mjs`, `charts.mjs`, `data.mjs`, `wire.mjs`, `time-ranges.mjs`, `wallet-registry.mjs`, `stake-registry.mjs`, `style.css`, `favicon.svg`
from this repository's `ui/` into `/opt/gramstat/ui`. Validate with `nginx -t` before reload.
Also copy `ui/fonts/` for the self-hosted Inter variable fonts (normal and italic)
and their SIL Open Font License. These are unmodified Inter v4.1 files from
`rsms/inter`, commit `e3a3d4c57d5ecc01453a575621882a384c1995a3`,
`docs/font-files/InterVariable{,-Italic}.woff2`. The nginx allowlist serves only
the two WOFF2 files; no third-party font service is required.

The [public TLS vhost](../deploy/nginx-public.conf) proxies to localhost:2007.
It is configured for Cloudflare: install
[`nginx-cloudflare-geo.conf`](../deploy/nginx-cloudflare-geo.conf) in nginx's
HTTP context and [`nginx-cloudflare-realip.conf`](../deploy/nginx-cloudflare-realip.conf)
as `/etc/nginx/snippets/gramstat-cloudflare-realip.conf`. The original TCP peer
must be an official Cloudflare address (or loopback for local checks). Trust
`CF-Connecting-IP` only from those ranges, inside this vhost; overwrite forwarded
headers before passing to the local origin. Update both range lists together.
For a different edge proxy, explicitly replace these peer/trust rules.

The API caches complete successful responses for five minutes, coalesces same-key
misses, allows eight source loads concurrently and retains at most 32 entries of
at most 32 MiB, with a 64-MiB total cache budget. HTTP has a 15-second request deadline; nginx also limits request
rate. Failed loads are not cached as successful zero data. The UI refreshes every
five minutes while visible and shows per-source freshness and per-point partial
coverage. Public GET responses can be cached for 60 seconds.
Requests are GET/HEAD only, without bodies; API request URIs are limited to
2048 bytes. The ClickHouse client ignores environment proxies and redirects.

The UI runs six range tasks concurrently, reserving the other two reader slots
for the independent Account types snapshot and on-demand Tokenomics rounds.

The default view is **Last 180 days**, with **Only complete daily periods** off.
It follows the latest indexed supply block's second, like the other **Last …**
presets, with an exclusive API end one second later. The picker
shows exact bounds and the indexed-chain `Data through` timestamp; publication
timestamps and daily rows are never treated as exact live seconds. Relative
links use `last=<seconds>` (or `range=all`), so reload and automatic refresh
resolve against fresh coverage. Fixed `from`/`to` links remain supported.
**Only complete daily periods**, above the presets, adds `completeDays=1` and
clips the end to a verified UTC midnight. It does not round to months or alter
the independent Active wallets / Activity interval selectors. Historical gaps
and per-source partial flags remain visible. Arrow navigation and the magnifier
zoom-out control create fixed intervals; automatic refresh does not add browser
history entries or interrupt an open picker.

## Verification

```
make test
make vet
```

The SQL integration test uses isolated ClickHouse-local consumer fixtures and
executes every read query: exact money, NULL fees, partial flags and rejecting
stale geo joins. HTTP tests cover input limits, cache coalescing, rejected writes
and safe errors. Before exposing an installation,
check read access and denial of writes for its actual ClickHouse role, API payloads,
static allowlist, headers and the UI in a browser.
## Wallet activation versions

`/api/v1/wallets` additionally returns `activations.points[].versions`, an exact
decimal-string map of all 18 frozen wallet versions. Its sum must equal that
point's `value`; the API rejects inconsistent maps. Legacy/unprepared maps are
`null`, with coverage listed separately in `activations.versionCoverageDays`.
Closed and partial points retain the existing publication identity and
transaction-time cutoff. Apply the writer's activation column migration first.

The Activations per day UI plots two filled layers with straight boundaries:
Tg-wallet and Others, with an independent Total overlay for all activations.
Others sums the versions checked in its dropdown. Layer
visibility (`hideActivations`) and excluded Others versions (`excludeWallets`)
are independent URL parameters. Total retains its original values when layers
are hidden or Others versions are unchecked. The readout and average follow
Total while it is visible, otherwise the selected stack. Missing breakdowns
remain gaps; an independently known Total can still be displayed.

## Latest account code hashes

`GET /api/v1/accounts/code-hashes?limit=1000` returns the latest fully published
distribution from the Go aggregator. `limit` is 1–1000 (default 1000); no time
range is accepted. The endpoint reads only ClickHouse.

`snapshot` contains its UUID, collection start/end, publication time, full
`hashCount` and `indexedAccounts`, observed MC range and
`consistency: "live-index-scan"`. The MC range is provenance, not an exact
block-state boundary. This population comprises current code-hash index
memberships; active accounts without code are not included.

`codeHashes` is sorted by `accounts` descending, then `codeHash`. Counts and the
exact `topAccounts`, `otherAccounts`, and `otherCodeHashes` are decimal strings.
No completed snapshot means `snapshot: null` and unknown (null) totals.
The optional GSC1 Accept header does not change this endpoint's JSON format.

The writer owns `gramstat.account_code_hash_counts` (64 complete prefix maps per
UUID) and `gramstat.account_code_hash_snapshots` (completion metadata written
last). Grant the API user SELECT on both. Readers capture one completed UUID
before fetching its top rows, so a concurrent publication cannot mix totals and
counts. Interface/group classification is not part of this endpoint.

## Account types

`GET /api/v1/accounts/types` returns the latest fully published tree. It accepts
no historical range. The response has `schemaVersion: 1`, `snapshot`, and `nodes`.
No publication yields `snapshot: null` and an empty node array, not zero accounts.

Snapshot fields include `publicationId`, `countsSnapshotId`, `featureId`,
`observedDay`, `featureDay`, `abiRevision`, `classificationVersion`, UTC observation
start/end/publication times, exact `indexedAccounts`/`hashCount`, and the observed
MC range. `scope` is `latest-code-hash-indexes`; `consistency` is `live-index-scan`.

Every node has a stable `id`, `parent`, `label`, decimal-string `accounts`,
`hashes`, `known`, `inferred`, `unknown`, and its terminal `leaves`. The root is
`all`. Parents partition into disjoint children. Terminal nodes include
`evidence` (`code_hash`, `get_methods` or `unknown`) and reviewed/inferred roles.
The API rechecks all parent totals and evidence subtotals before serving a tree.

Drill-down captures that publication:

```text
/api/v1/accounts/types?publication=<uuid>&node=<id>&limit=100&offset=0
/api/v1/accounts/types?publication=<uuid>&node=<id>&search=<hash-fragment>
/api/v1/accounts/types?publication=<uuid>&hash=<hex-or-base64>
```

Node requests return ordered code-hash `rows`, the selected `node`, exact
`matchedAccounts`/`matchedHashes`, and pagination. `limit` is 1–200 (default 100);
`offset` is 0–5,000,000. Search is at most 64 characters: case-insensitive hex or
case-sensitive base64 substring. Search totals describe the matching population;
the prepared node's total is unchanged.

Hash details return `detail: null` when the hash is absent from the captured
population. Otherwise they include exact counts, classification leaf, static
method availability/IDs/possible names, the interval in which static metadata was
read, and every matching ABI description with declared signatures and links.
Static IDs do not prove successful execution or interface conformance.

All calls return JSON (optionally gzip); GSC1 is not used. The latest pointer
response is cached for one minute. Immutable publication-specific views use the
ordinary bounded cache.

The writer owns `gramstat.account_type_features`,
`gramstat.account_type_feature_sets`, and `gramstat.account_type_snapshots`.
The API needs SELECT only on these and the existing code-hash count table.
It reads prepared immutable method metadata rather than the live source table.
