// Closed schemas reject unknown keys, including unexported local configuration.
const str = (x, max = 2000) => typeof x === "string" && x.length <= max;
const num = (x) => typeof x === "number" && Number.isFinite(x);
const bool = (x) => typeof x === "boolean";
const date = (x) =>
  str(x, 10) &&
  /^\d{4}-\d{2}-\d{2}$/.test(x) &&
  !Number.isNaN(Date.parse(x)) &&
  new Date(x).toISOString().slice(0, 10) === x;
const iso = (x) =>
  str(x, 40) &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(x) &&
  date(x.slice(0, 10)) &&
  !Number.isNaN(Date.parse(x));
// Source trading reports use Asia/Shanghai wall time; timezone-less timestamps
// are interpreted explicitly as +08:00, independent of the server timezone.
const tradingTime = (x) =>
  iso(x) ||
  (str(x, 30) &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(x) &&
    iso(x + "+08:00"));
const nullable = (f) => (x) => x === null || f(x);
const arr = (f, max) => (x) =>
  Array.isArray(x) && x.length <= max && x.every(f);
const shape = (spec) => (x) =>
  x !== null &&
  typeof x === "object" &&
  !Array.isArray(x) &&
  Object.keys(x).length === Object.keys(spec).length &&
  Object.entries(spec).every(([k, f]) => Object.hasOwn(x, k) && f(x[k]));
const n = nullable(num);
const market = nullable(
  shape({
    trade_date: nullable(date),
    up_count: n,
    down_count: n,
    flat_count: n,
    limit_up_count: n,
    limit_down_count: n,
    break_count: n,
    break_rate_pct: n,
    highest_streak: n,
    sentiment_label: nullable((x) => str(x, 100)),
    sentiment_score: n,
    index_close: n,
    run_at: nullable(tradingTime),
    index_pct: arr(
      shape({
        name: nullable((x) => str(x, 100)),
        pct: n,
        thscode: nullable((x) => str(x, 40)),
      }),
      10,
    ),
  }),
);
const dailyStats = shape({
  candidates: n,
  passed: n,
  pushed: n,
  first_board_count: n,
  ice_day: nullable(bool),
});
const gate = shape({
  gate: (x) => str(x, 100),
  passed: bool,
  detail: (x) => str(x, 2000),
});
const pick = shape({
  code: (x) => str(x, 20),
  name: (x) => str(x, 100),
  score: n,
  boards: n,
  industry: nullable((x) => str(x, 100)),
  gap_pct: n,
  pushed: bool,
  gates: arr(gate, 60),
});
const outcome = nullable((x) => x === 0 || x === 1);
const tracking = shape({
  push_date: date,
  slot: (x) => str(x, 40),
  line: nullable((x) => str(x, 100)),
  name: (x) => str(x, 100),
  code: (x) => str(x, 20),
  board: n,
  score: n,
  reason: nullable((x) => str(x, 2000)),
  hit: outcome,
  promoted: outcome,
  settled: bool,
  settle_date: nullable(date),
});
export const validateSnapshot = shape({
  schema_version: (x) => x === 1,
  synced_at: iso,
  trade_date: date,
  daily: shape({
    trade_date: date,
    run_at: nullable(tradingTime),
    stats: dailyStats,
    picks: arr(pick, 6000),
    market,
  }),
  review: shape({
    trade_date: nullable(date),
    hit_rate_pct: n,
    pushed_count: n,
    hit_count: n,
    miss_count: n,
    limit_up_total: n,
    second_board_total: n,
    above_third_total: n,
    market,
  }),
  stats: shape({
    from_date: nullable(date),
    to_date: nullable(date),
    pushed: n,
    hit_rate_pct: n,
    mean_pct: n,
    notes: nullable((x) => str(x, 5000) || arr((v) => str(v, 2000), 100)),
  }),
  tracking: arr(tracking, 10000),
  reports: shape({
    morning: (x) => str(x, 250000),
    review: (x) => str(x, 250000),
  }),
  history: arr(
    shape({ trade_date: date, pushed_count: n, hit_rate_pct: n, hit_count: n }),
    1000,
  ),
  quality: arr((x) => str(x, 2000), 100),
});
