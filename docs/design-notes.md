# Design notes

Long-form rationale behind the dashboard's layout rules, its scoring and its
payload fields. The [README](../README.md) is the entry point; this file is
where the "why" lives so the README can stay short.

## Layout and type

### The name and the title

The node page is the *schnode dashboard* — the validator is `octra schnode`, so
`node dashboard` named the machine type rather than this node. The name is the
home nav label, the home hero title, the `<title>` suffix, the meta description
and the brand link's tooltip on all four pages. `schnode dashboard` is 16
characters against 13, and the hero title is nowrap and sized off its column
(11.6cqi in the two-column layout, 12cqi when stacked under 1000px), so it is
the longest title the scale has to clear: 8.05em wide, 0.94 columns at 1280
(43px of slack) and 0.97 at 390 (10px). At the previous 13cqi it was 1.047
columns and ran 16px past the shell on a phone.

### The brand

The topbar's brand is the ring plus the wordmark `octra` and nothing under it.
It used to carry the page name in a second line (`node dashboard`, `validator
performance`, `decentralization`, `octrifier`) — which is the hero title
directly below it, the tab title, and the label in the nav, said a fourth time.
Removing it also fixed the alignment: `octra` has no descenders and only a
short ascender, so a 24 px line box centred on the ring left the ink 1 px low;
`transform: translateY(-1px)` on `.brand h1` puts the ink centre on the ring's
centre (measured, 0.01 px). The narrower brand is what let the price ticker
keep its place down to a 760 px viewport instead of 820 px.

### Spacing

One set of spacing rules, declared once in `static/header.css`, applies to all
three pages:

| what | rule |
| --- | --- |
| page gutter | `--gutter: clamp(14px, 5.8vw, 60px)`; `.shell` is `min(1440px, 100% - 2*gutter)`, centred |
| shell padding | `clamp(10px, 1.8vh, 26px) 0 clamp(6px, 1.1vh, 18px)` on laptop heights, `clamp(14px, 2.8vh, 36px)` / `clamp(8px, 0.8vh, 22px)` from 820 px up |
| space between blocks | `--gap-section: clamp(10px, 1.4vh, 20px)`, as a flex `gap` on `.shell` — one value for every pair of blocks, no block carries its own spacing margin |
| leftover height | collects above the footer (`.shell > footer { margin-top: auto }`), never as extra space between blocks |
| panel header | `min-height: clamp(48px, 6.8vh, 86px)`, `padding: clamp(8px, 1.2vh, 18px) 24px` on laptop heights; `17px` under 680 px |
| footer | `padding: 22px 0` |

The host health row keeps its natural height: `.dashboard-grid` is
`flex:0 0 auto`, so the panel is never stretched to fill leftover height. It
used to be `flex:1 1 auto` (the row absorbed spare height, which inflated the
panel on tall windows); the cap added to stop that,
`max-height:clamp(290px,30vh,360px)`, was below the panel's natural height
(317px at 1280x900) for every window under ~1080px tall, so it cut the bottom
off the gauge-stats column — the `octra-node …` uptime line sat on the panel
border. With no cap and no grow, the measured gauge-stats bottom padding is
18px at 1280x900, 1600x900, 1024x768, 1000x700, 1920x1080 and 390x844, and the
leftover height collects above the footer where the table above says it should.

This used to be two systems. The node page spaced its blocks with a flex gap on
`.shell` while the two sub-pages used a fixed `20px` `margin-bottom` on
`.panel`/`.statbox`/`.grid2` and nothing at all between the top bar and the hero
or between the hero and the first block, so the same pair of blocks was 12.6 px
apart on the node page and 20 px apart everywhere else, and the hero's top edge
moved by 12 px depending on which page you were on. The gap now lives on `.shell`
for every page; measured at 1280×900, 1440×900, 1024×768, 1920×1080 and 390×844,
every block-to-block gap is identical across the three pages.

### Typography

One type scale, declared once in `static/header.css`, is shared by all three
pages. A role picks a step off the ladder; nothing else sets a font size:

| token | size | used for |
| --- | --- | --- |
| `--t-micro` | `10px` | captions, table headers, meta labels and captions, footer, strip labels and captions |
| `--t-body` | `11px` | mono body text: table cells, glossary, cell labels, gauge labels |
| `--t-value` | `clamp(15px, 2vw, 24px)` | the big number in a top strip (`.validator-strip dd`, `.statbox .strip dd`) |
| `--t-metric` | `clamp(17px, 6.2vw, 27px)` | the big number inside a panel cell (`.gauge-stats b`, `.cpu-graph-head strong`, `.statbox .cell strong`) |
| `--t-head` | `15px` | panel titles (`.panel-title`, `.cpu-graph-head span`) |

Two font stacks are also named once — `--font-mono` (`"DM Mono", monospace`) and
`--font-sans` (`"DM Sans", …`) — and every rule reads one of them instead of
repeating the stack. `html` uses `--font-sans`; all mono text uses `--font-mono`.

The two value steps scale with **width only**. An attempt to make them
height-aware as well (so a 600 px-tall window would shrink the numbers to match
its shorter boxes) was reverted: the strip and the KPI cell are as wide in a
short window as in a tall one, so that only made the type small for no reason —
the strip value fell to 14 px at 1280×600 where it had always been 24 px.

Weights and tracking travel with the role, not the page: strip and metric values
are `--w-value: 500`; the tracking `-.035em` belongs to the strip value alone
(`--ls-value`), the KPI numbers never carried it. `dt` is bold in the UA
stylesheet, so `.validator-strip dt` / `.statbox .strip dt` set `font-weight:
400` explicitly — the `font:` shorthand they used to use did that for free.

This ladder replaced numbers that had drifted between pages: the top strip's
label and caption were 11 px on the node page and 10 px on the sub-pages, the
strip's value was `clamp(13px, 2.1vw, 24px)` against `clamp(15px, 2vw, 24px)`,
and the KPI number inside a panel was 27 px with three per-breakpoint caps
(22/23/24/27 px) on the node page against a flat 32 px on the sub-pages. The
same fact rendered at a different weight of type depending on which page you
were on. Measured after the change at 1280×900, 1440×900, 1024×768, 1280×600,
1920×1080, 1050, 999, 700, 390 and 340 px: every role resolves to the same
computed size, weight and tracking on all three pages, and no strip value or KPI
number overflows the cell it sits in.

The chart primitives — `.panel-body`, `.legend` (and its swatch rules), the bare
`svg` sizing rule, `.lbl` (axis labels) and `.trendfoot` (the reading under a
plot) — live in `header.css`, not in `shared.css` where they used to. The node
page plots a trend of its own and loads `style.css`, `header.css` and `hero.css`
only, so those rules were unreachable without a copy. `header.css` is linked by
all four pages, so one definition now serves the node page's rank trend and the
sub-page charts. `performance.html` no longer carries its own `.trendfoot`
or `.legend[hidden]` rule.

The three second-series lines are all dashed orange (`#b35c00`) and all keyed
with the same `.legend i.dash.avg` swatch: a dashed swatch in that colour,
rather than the solid orange block or the blue dashed rule those keys used
before. A key that does not match the line it names is worse than no key.

`.grid2` on the decentralization page is two equal columns
(`repeat(2, minmax(0, 1fr))`) around the cumulative and Lorenz panels; it was
`1.65fr 1fr`, which gave the cumulative chart 60 % of the row and Lorenz a
squeezed column with 6px labels in its original 640x400 viewBox. Equal columns
means the two charts get the same measured width, so they also share one height
rule (`pairedPlotHeight`, 0.46 of the width clamped to 200-340, and 0.8 clamped
to 190-280 below `PAIRED_BREAK` = 460). The break is 460 rather than the default
560 because the chart sits in a half-width column: at the 1101 px edge the svg
is 434 px, which a 560 break would treat as a phone. The Lorenz panel carries
its own legend row (`lorenz curve`, `perfect equality`) so both plots start and
end on the same line inside their panels.

Line weights are one table in `common.js`: `STROKE_MAIN = 2`, `STROKE_DASH =
1.6`, `STROKE_GUIDE = 1`. Every line chart draws at its measured CSS pixel box
(`chartFrame`, or the cpu canvas at the same CSS scale), so those numbers are
CSS pixels at every viewport width — nothing gets thinner or thicker as the box
shrinks. They were not always one table: the cumulative voting weight chart used
2.5 and the Lorenz curve 1.8 while the rank trend, the trend chart and the cpu
chart used 2, so the same kind of line read at three weights across the site.
Guides and reference lines (grids, cumulative thresholds, the Lorenz diagonal,
the cpu axis) are 1 px everywhere.

The legend keys use one vocabulary, so a swatch and the thing it names cannot
disagree. Every key is 16 px wide and `.legend > span` is `inline-flex` with
`align-items: center`, which is what centres a 1 px guide and a 14 px marker on
the same line without the `vertical-align` / `margin-bottom` nudges that used to
put the thinner keys 0.5 px above the rest. Weights: `.legend i.line` 2 px
(solid series), `.legend i.dash` 1.6 px (dashed comparison series),
`.legend i.guide` 1 px (reference line), `.legend i` 3 px (block key for a bar),
`.legend i.mark` 5x14 px. Dashes are a `repeating-linear-gradient`, never a
dashed border: a 1.6 px border snaps to a whole device pixel, and a border dash
has a browser-defined length, so the old `.dash` keys read differently in
Chrome and Firefox. `.dash` carries the charts' 4/3 dash and `.guide` their 4/4
dash, the same `stroke-dasharray` the svg draws. The marker key is the chart's
own gradient (white 20 %, ink 60 %, white 20 %) at the bar's 14 px height, so
it reads as the tick it names rather than a black block.

Colours are classes, not inline styles, and each one is the variable the chart
uses: `c-blue2` (--blue2), `c-good` (--good), `c-warn` (--warn), `c-bad`
(--bad), `c-muted` (--muted), `c-orange` (#b35c00, the SCHNODE / second-series
colour), `c-lilac` (#8f8fff, other chains), `c-slate` (#8a8a8a, mining pools).
A dashed key takes its colour from `--sw`, which the class sets, so a `guide`
or `dash` name only has to change its class to change both line and swatch.

`renderRankTrend` lives in `common.js` and draws the node's rank chart for the
node page's `rank trend` panel, taking the panel/svg/footer/legend ids as an
argument. `/performance` no longer has a rank-trend panel at all: the panel,
its wrapper and its `renderTrend(D)` call were removed from the page, along
with its glossary row (`rank trend`) — the ranking table's `#` column already
carries the same rank with the six-hour movement arrows, and the table sorts by
rank. `/api/performance` still ships `rank_trend` (it is the same object
`/api/snapshot` ships, built by `snapshot_rank_trend`), but nothing on the page
reads it now.

`static/shared.css` holds the ~100 rules that were byte-identical in the inline
`<style>` blocks of `performance.html` and `decentralization.html` (hero,
statbox, panel, sync card, table, chips, chart axes). Each page still carries its
own page-specific rules inline. The split was verified by comparing the computed
style of every element before and after at 1280 px and 390 px: identical.

`static/hero.css` is the one implementation of the hero strip (eyebrow, page
title, epoch row, the dotted meta line, the blue status card and its ring). It
used to exist twice — grown in `style.css` for the node page and as a stale copy
in `shared.css` for the two sub-pages — and the copies had drifted: the title and
epoch were sized off the viewport on one page and off the column on the other, the
tracking differed, and the ring was 130 px on the sub-pages but height-scaled to
56–88 px on the node page. Every page links this file after `header.css`, so the hero is
the same everywhere; `style.css` and `shared.css` carry no hero selectors. (A
page's own stylesheet comes after this one: `performance.css`,
`decentralization.css`, `octrifier.css`.)

### The ring must hold its label

The status card's ring draws a value on top and a label underneath
(`median score`, `nakamoto ⅓`, `of 40`) — the label is a fixed 10 px of DM Mono
on every page, so the ring cannot simply scale down with the viewport: below a
certain size the text crosses the white band. It used to, at every breakpoint
that scaled the ring by `vh`/`vw`.

Two coupled settings keep the label inside the hole:

- `--ring-band: 7%` on `.sync-ring` (the host-health gauges keep 9%) leaves an
  86 % hole instead of 82 %.
- `--ring-min: 116px` is a floor on `--ring-size`; every breakpoint that scales
  the ring is `clamp(var(--ring-min), …, max)`, and the narrowest phone rule is
  just `var(--ring-min)`. At the floor the hole is 100 px and the widest label
  (`median score`, 70.8 px) has ~6 px of clearance at its corners.

`--ring-value` is derived from the ring size (`calc(var(--ring-size) * .245)`)
so the number keeps its proportion to the ring instead of being clamped
separately. Measured clearance between the text's bounding corners and the hole
edge at the 116 px floor: 6.3 px on /performance (`median score`), 10.9 px on
/decentralization (`nakamoto ⅓`), 19.7 px on the node page (`of 40`) — checked
at 1280, 900, 700, 390 and 330 px.

The hero meta line (`.hero-meta`) is one shared strip of dotted-separated facts.
`recent cadence` — the median gap between the last 24 finalized epochs plus its
95th percentile — is printed with the same value on every page, from one server
helper (`cadence_stats`). A container query on `.hero-copy` stacks the strip as
soon as the copy column can no longer hold it on one line, so a wrapped item
never keeps a dangling divider.

### Tables

Both ranking tables are wider than their panel at some widths (the performance
page's ten columns, the decentralization page's seven weight columns), so
`shared.css` contains a ladder of rules that each give the table room to fit
rather than making the reader scroll sideways. `.table-wrap` keeps
`overflow-x:auto` as a last resort, but it is not reached between 681px and
1920px any more.

1. Header cells wrap (`white-space: normal`, with `.arrow` kept unbroken), so a
   column's minimum width is its longest word instead of the whole label.
2. Cell padding scales with the viewport: `padding: 10px clamp(3px, .72vw, 12px)`
   with `clamp(8px, 1.5vw, 24px)` at the first and last column.
3. The address column is capped: `width`/`max-width: clamp(192px, 18vw, 240px)`.
   `max-width` is ignored on a table cell under `table-layout: auto`, so the cap
   is declared as `width` too — that was the bug that let the column grow to
   352px at 1280px while `max-width` said 260px. 192px is the measured width of
   the widest cell (an address plus a `new · 241e` chip) so the ellipsis only
   appears if content really outgrows the column.
4. The inline efficiency/throughput bars are capped at 14px, so the percentage
   beside them sets the column width instead of the bar.
5. Under 940px, the two widest body cells (`sealed / expected`,
   `rewards (window, oct)`) wrap onto two lines.
6. Under 810px, the address cell wraps its chips onto a second line inside the
   same row instead of holding the column open at its 192px floor.

Body type stays at the 11px step throughout: the fit is won with padding and
wrapping, not by shrinking the font. Measured overflow is 0 at 681, 700, 740,
760, 780, 790, 810, 820, 860, 900, 960, 1000, 1100, 1280 and 1920px on both
pages. Under 680px the tables switch to the existing card layout (each cell
labelled by its `data-label`), which is a block layout and cannot overflow.

### Glossary

Each page's glossary is a legend for the numbers that page prints: a term
belongs there only when the value behind it is on screen, and the wording is
checked against the code that computes it. A scan of the index and
performance glossaries found two such mismatches:

* `/performance` `hhi` read "0 = even, 10,000 = one holder". The index is
  `sum(share²) × 10,000` over shares that sum to 1, so an even split sits at
  10,000 ÷ n (244 with the current 41 validators), never 0. It now reads
  "floored at 10,000 ÷ n; an even split sits at that floor, one holder at
  10,000" — the wording `/decentralization` already used.
* the node page's `quorum / f` described `f` (the BFT fault bound) although
  that page prints only the quorum count (`28 / 41` in the hero). The entry
  is now `quorum` and describes just that count. `quorum / f` stays on
  `/performance` and `/decentralization`, where the `validators` KPI does
  print both (`quorum 30 · f 14`).

Keep a description the same length as its neighbours: the glossary is one
3-column grid and each row's height is its tallest entry, so one long sentence
makes its row stand out. The rule the four pages now follow is *one sentence of
12–22 words* — two or three lines in a column at desktop width, 66 to 129
characters across all 77 entries — and the measurement is the rendered `dd`
height ÷ its line-height, checked on every page. For a long time it was not:
`base window` ran to eight lines and 62 words, `dither cell` to 63 words,
`octra.forum check` to 51, `exposed` and `confidence` to five lines, and one
row could be 250px tall beside a 76px neighbour. What did not fit moved to
where it is read: the ladder numbers (1024 → 240 px, webp then jpeg, q 0.82 →
0.30, 44,000 bytes) are in the README, the dither mechanics are in the
`dither cell` tooltip, the base-window look-back is in the scoring strip's own
tooltip, and the definitions shared by more than one page (`SHARED_DEFS` in
`common.js`) stay byte-identical so the length cannot drift apart again.
`header.css` says the same next to the glossary rules.

The octrifier legend is titled `what the controls do` to match the other three
pages' `what the numbers mean`: it covers the controls, not the output figures,
and it now carries one entry per control the panel has — `threshold`,
`charset`, `font size` and `auto size` were the four missing, and `threshold`'s
tooltip already said "— see legend" for an entry that was not there. Sixteen
terms, alphabetical, each the same 12–22 words.

`/performance` had 20 entries in a 3-column grid, so the last row held two and
left an empty third cell. It now carries an `expected gap` entry — the term the
`consistency` and `stale` tiles both refer to ("within 2× the expected gap",
"no seal in > 2× expected gap") but that was never defined: *"the mean gap
between seals this validator's stake implies: 1 ÷ its share of stake;
consistency and stale test 2× it."*
Removing the rank-trend panel also removed its `rank trend` glossary row, back
to 20 entries and an empty cell again; that cell now carries `raw score` — the
details row prints `raw score x → shrunk y` on every validator and nothing
defined it: *"the four-component total before the shrink toward the field
median; the details row shows raw → shrunk."* The grid is 21 entries (seven
full rows) again, and both new entries sit in a 93px row like the rest.

`static/common.js` holds the helpers the pages used to define separately:
`$`, `REFRESH_MS`, `fmt`, `esc`, `octShort`/`octCompact`, `usdPrice`,
`renderPrice`, `refreshPrice`, `startPriceTicker`, `startSnapshotTicker`,
`renderRelease`, `tick`, `renderSourceBadge` and `renderConnection` (which
takes one state word — live, degraded, stale, offline — and writes the pill's
label and its dot's colour together). The index page loads it before
`script.js`; the sub-pages load it before their script, and the octrifier page
calls `startSnapshotTicker()` from its one inline script.

## Performance scoring and payload notes

`raw_score` = 100 × (0.45·availability + 0.20·recency + 0.20·consistency +
0.15·throughput). `score` shrinks only the **optimistic excess** of `raw_score`
over the field median, with `SCORE_PRIOR` = 25 seals of prior:

    score = raw − (1 − sealed / (sealed + 25)) · max(0, raw − median(raw))

so a validator with 4 seals that reads 100 loses most of its 9-point lead over
the field (→ ~95.6), a 200-seal validator keeps ~89 % of its lead, and
anything at or below the median is left exactly as measured (a validator with
no seals still scores ~5 rather than being floated up to the median). Equal
scores are broken by `confidence`. Rows with `confidence` < `LOW_CONFIDENCE`
(0.75, i.e. under ~30 seals) are flagged `low_confidence`.

`expected` is integrated over the weight each validator
**actually held in each epoch** of the window: a bond or withdrawal mid-window
changes the share only from that epoch onward, so a bond increase is not scored
as missed seals while the window still contains older epochs (and a late joiner
is not penalised for epochs before it bonded). This needs a small bond history
scanned from `octra_transactionsByEpoch` (`validator_bond` / `validator_withdraw`)
and cached in the backend. `throughput` is tx/seal shrunk toward the network
median and divided by the 90th percentile of the set, capped at 1.

`consistency` is `pass_rate ÷ (1 − e⁻²)`: `pass_rate` is the share of
inter-seal gaps within 2× the validator's expected gap, and dividing by 0.865
(the value a validator sealing at random with its own weight would reach)
makes it read 1.0 for a healthy validator at any sample size. `cadence_p95`
and the score quartiles use a nearest-rank percentile over a **sorted** list.

```jsonc
  "history": [                          // one point per 30 min, kept 7 days
    { "t": 1797961200, "med": 90.8, "top5": 50.4, "lowconf": 27 }
  ],
  // the node's own rank series — the SAME object /api/snapshot ships under
  // "rank_trend", built by the same helper. /performance no longer plots it
  // (that page's rank-trend panel was removed); it stays in the payload
  "rank_trend": {
    "address": "oct…",
    "series": [[1797961200, 9, 96.2], [1797963000, 7, 95.8]],
    "deltas": { "day": { "rank": 3, "avg_rank": 1.2, "score": 4.2, "hours": 24.1 },
                "week": { "rank": null, "avg_rank": null, "score": null, "hours": null } },
    "oldest": { "rank": -11, "avg_rank": 3.1, "score": null, "hours": 15.3, "usable": true },
    "span_seconds": 54997
  },
  "rank_history": {                     // per validator: [t, rank], last 24 h of samples
    "oct…": [[1797961200, 1], [1797963000, 1]]
  },
  "deltas": {
    "day":  { "med": 0.4, "top5": -0.7, "lowconf": 0 },
    "week": { "med": null, "top5": null, "lowconf": null }   // null: no sample that old yet
  },
  // the oldest sample in the store, quoted by the trend caption when the
  // store is younger than a day and the day/week deltas are still null
  "oldest": { "med": -0.2, "top5": -4.0, "hours": 15.3, "usable": true }
}
```

A store younger than a day has no day baseline, so the trend caption used to
print a placeholder for the first 24 h while holding hours of data. It now
quotes the oldest sample with its real age (`usable` is false until it is at
least an hour old, which is the same one-hour rule `rankBaseline` applies to the
rank-movement arrows in the table).

`deltas` / `oldest` still describe the set-wide series (`med`, `top5`,
`lowconf`). Nothing on `/performance` reads them now: the `rank trend` panel
that quoted `rank_trend`'s own `deltas`/`oldest` was removed, so the page's
only consumer of this object is gone. The node page still reads its own
`rank_trend` from `/api/snapshot`.

`rewards_raw` is **all** reward the validator received in the window, summed
over every role in `epoch_summaries[].reward_recipients`: the once-a-day
validator-share distribution (`rewards_share_raw`, the large number) plus the
small per-epoch proposer fee (`rewards_proposer_raw`). Counting only the
proposer role understated real income by ~1000× on mainnet.

## Decentralization payload notes

The concentration summary is one row of five cells under the five-cell strip
(`validators`, `top 1 share`, `top 5 share`, `top 10 share`, `bootstrap share`),
so the two grids line up column for column. The `seal nakamoto`,
`next set change` and `effective validators` cells were removed, and the
glossary rows that were only ever shown there went with them. The payload
still carries `nakamoto_seals`, `scheduled` and `effective_validators` —
nothing on the page reads the first two now, so a backend may drop them.

The trend panel is the plot alone: the four metric tiles above it were removed
(they repeated numbers the summary grid and the strip already show). `deltas`
and `oldest` are therefore shipped but unread on this page too — `history` is
all the chart needs.

Line charts and flat series: the right-hand axis of the trend chart labels the
Nakamoto series, which is a count and normally constant (4 for a set that does
not change). A constant series is drawn flat at the middle of the plot, so its
single tick label is placed beside the line at that height rather than at the
top of the axis, where the old code emitted it and where it pointed at a value
the line was not at. A varying series still gets the four gridline ticks, never
the same value printed twice.

`kind` is one of `major`, `privacy`, `pow` or `octra`; the page shows a chip for
privacy and mining-pool rows. Chain names and pool notes are third-party text —
keep them short and plain (they are escaped client-side, but they are the only
externally-sourced strings on the site). Data comes from nakaflow.io, and
Bitcoin's row from mempool.space `api/v1/mining/pools/1w`; both are cached 30
minutes with a built-in fallback list so the panel still renders offline.

### Layout conventions (spacing, type, tables, glossary)

Spacing lives in `static/header.css`:

| what | rule |
| --- | --- |
| page gutter | `--gutter: clamp(14px, 5.8vw, 60px)`; `.shell` is `min(1440px, 100% - 2*gutter)` |
| space between blocks | `--gap-section: clamp(10px, 1.4vh, 20px)` as a flex `gap` |
| panel header | `min-height: clamp(48px, 6.8vh, 86px)`, `17px` under 680 px |

Type is one scale (also `header.css`); a role picks a step and nothing else sets
a font size:

| token | size | used for |
| --- | --- | --- |
| `--t-micro` | 10px | captions, table headers, footer |
| `--t-body` | 11px | mono body: table cells, glossary |
| `--t-value` | `clamp(15px, 2vw, 24px)` | number in a top strip |
| `--t-metric` | `clamp(17px, 6.2vw, 27px)` | number in a panel cell |
| `--t-head` | 15px | panel titles |

Rules worth keeping in mind when editing:

- **Tables fit; they do not scroll sideways.** Under 680 px both tables become
  card lists.
- **Long rankings show the top 20**, with one `.more-btn` bar that opens the
  full set and carries the total; `common.js syncMore()` wires it.
- **One line weight table for every chart.** `common.js STROKE_MAIN = 2`,
  `STROKE_DASH = 1.6`, `STROKE_GUIDE = 1`; charts draw at their measured CSS
  pixel box, so these are CSS pixels at every width.
- **Glossary entries earn their place**: only terms whose value is on screen,
  wording checked against the code, alphabetical, one row's height. Terms shared by
  more than one page live once in `common.js SHARED_DEFS`.
- **Validator categories**: the server sends a `categories` list (label, CSS
  class, definition, count, share). `bootstrap` = the opening validator set from
  the official node config; named operators come from `NAMED_VALIDATORS` in
  `server.py`. A row carries at most one chip.
- **The octrifier page is a dashboard page, not a widget**: it reuses the shared
  topbar, hero, panel header and glossary; its own CSS only styles sliders,
  selects and the preview stage.

Details and measurements: [docs/design-notes.md](docs/design-notes.md).
