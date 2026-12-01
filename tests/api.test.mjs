import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createApp, hashPassword } from "../server/app.mjs";
const snapshot = {
  schema_version: 1,
  synced_at: "2026-11-30T00:00:00Z",
  trade_date: "2026-11-30",
  daily: {
    trade_date: "2026-11-30",
    run_at: "2026-11-30T00:00:00Z",
    stats: {
      candidates: 0,
      passed: 0,
      pushed: 0,
      first_board_count: 0,
      ice_day: false,
    },
    picks: [],
    market: null,
  },
  review: {
    trade_date: "2026-11-30",
    hit_rate_pct: 0,
    pushed_count: 0,
    hit_count: 0,
    miss_count: 0,
    limit_up_total: 0,
    second_board_total: 0,
    above_third_total: 0,
    market: null,
  },
  stats: {
    from_date: "2026-11-30",
    to_date: "2026-11-30",
    pushed: 0,
    hit_rate_pct: 0,
    mean_pct: 0,
    notes: [],
  },
  tracking: [],
  reports: { morning: "test", review: "" },
  history: [],
  quality: [],
};
async function fixture() {
  const db = new PGlite();
  await db.exec(
    await readFile(
      new URL(
        "../netlify/database/migrations/202611300001_initial.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  let now = Date.parse("2026-11-30T00:00:00Z");
  const env = {
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD_HASH: await hashPassword("good-password-123"),
    SYNC_TOKEN: "agent-secret",
    ALLOWED_ORIGINS: "https://example.github.io",
  };
  const app = createApp({ db, env, clock: () => now });
  async function call(path, method = "GET", body, token, headers = {}) {
    const r = await app(
      new Request("https://api.test/api" + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { ip: "127.0.0.1" },
    );
    return { status: r.status, data: await r.json(), headers: r.headers };
  }
  const login = await call("/login", "POST", {
    username: "admin",
    password: "good-password-123",
  });
  assert.equal(login.status, 200);
  return {
    db,
    call,
    admin: login.data.token,
    advance: (ms) => (now += ms),
    env,
  };
}
test("auth enforces roles, revocation, logout, expiry and CORS", async () => {
  const f = await fixture();
  try {
    const { call, admin } = f;
    assert.equal((await call("/dashboard")).status, 401);
    assert.equal(
      (await call("/dashboard", "GET", undefined, admin)).status,
      404,
    );
    assert.equal(
      (
        await call(
          "/admin/users",
          "POST",
          { username: "viewer", password: "viewer-password" },
          admin,
        )
      ).status,
      201,
    );
    const v = await call("/login", "POST", {
      username: "viewer",
      password: "viewer-password",
    });
    assert.equal(v.status, 200);
    assert.equal(
      (await call("/admin/jobs", "POST", { action: "sync" }, v.data.token))
        .status,
      403,
    );
    assert.equal(
      (await call("/admin/users/viewer", "PATCH", { active: false }, admin))
        .status,
      200,
    );
    assert.equal(
      (await call("/me", "GET", undefined, v.data.token)).status,
      401,
    );
    assert.equal(
      (await call("/admin/users/admin", "PATCH", { active: false }, admin))
        .status,
      403,
    );
    assert.equal(
      (
        await call("/me", "GET", undefined, admin, {
          origin: "https://evil.test",
        })
      ).status,
      403,
    );
    assert.equal((await call("/logout", "POST", {}, admin)).status, 200);
    assert.equal((await call("/me", "GET", undefined, admin)).status, 401);
    const next = await call("/login", "POST", {
      username: "admin",
      password: "good-password-123",
    });
    f.advance(13 * 3600000);
    assert.equal(
      (await call("/me", "GET", undefined, next.data.token)).status,
      401,
    );
  } finally {
    await f.db.close();
  }
});
test("login throttle uses persistent counters", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 5; i++)
      await f.call("/login", "POST", { username: "admin", password: "wrong" });
    assert.equal(
      (
        await f.call("/login", "POST", {
          username: "admin",
          password: "good-password-123",
        })
      ).status,
      429,
    );
    f.advance(16 * 60000);
    assert.equal(
      (
        await f.call("/login", "POST", {
          username: "admin",
          password: "good-password-123",
        })
      ).status,
      200,
    );
  } finally {
    await f.db.close();
  }
});
test("snapshot validates and retains last good version", async () => {
  const f = await fixture();
  try {
    assert.equal(
      (await f.call("/agent/snapshot", "POST", snapshot)).status,
      401,
    );
    assert.equal(
      (await f.call("/agent/snapshot", "POST", snapshot, "agent-secret"))
        .status,
      200,
    );
    assert.equal(
      (
        await f.call(
          "/agent/snapshot",
          "POST",
          { ...snapshot, tracking: [{ code: 42 }] },
          "agent-secret",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await f.call(
          "/agent/snapshot",
          "POST",
          { ...snapshot, secret: "bad" },
          "agent-secret",
        )
      ).status,
      400,
    );
    assert.deepEqual(
      (await f.call("/dashboard", "GET", undefined, f.admin)).data,
      snapshot,
    );
    assert.equal(
      (
        await f.call(
          "/agent/snapshot",
          "POST",
          {
            ...snapshot,
            reports: { morning: "x".repeat(4200000), review: "" },
          },
          "agent-secret",
        )
      ).status,
      413,
    );
  } finally {
    await f.db.close();
  }
});
test("jobs deduplicate, claim atomically, check lease and recover expiration", async () => {
  const f = await fixture();
  try {
    const jobs = await Promise.all([
      f.call("/admin/jobs", "POST", { action: "sync" }, f.admin),
      f.call("/admin/jobs", "POST", { action: "review" }, f.admin),
    ]);
    assert.deepEqual(jobs.map((x) => x.status).sort(), [201, 409]);
    const claims = await Promise.all([
      f.call("/agent/jobs", "GET", undefined, "agent-secret"),
      f.call("/agent/jobs", "GET", undefined, "agent-secret"),
    ]);
    const claimed = claims.map((x) => x.data.job).filter(Boolean);
    assert.equal(claimed.length, 1);
    const job = claimed[0];
    assert.equal(
      (
        await f.call(
          "/agent/jobs/" + job.id,
          "POST",
          { lease_token: "wrong", status: "completed" },
          "agent-secret",
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await f.call(
          "/agent/jobs/" + job.id,
          "POST",
          {
            lease_token: job.lease_token,
            status: "completed",
            message: "secret logs",
          },
          "agent-secret",
        )
      ).status,
      200,
    );
    assert.ok(
      !JSON.stringify(
        (await f.call("/admin/jobs", "GET", undefined, f.admin)).data,
      ).includes("secret logs"),
    );
    assert.equal(
      (await f.call("/admin/jobs", "POST", { action: "morning" }, f.admin))
        .status,
      201,
    );
    f.advance(25 * 3600000);
    const login = await f.call("/login", "POST", {
      username: "admin",
      password: "good-password-123",
    });
    assert.equal(
      (
        await f.call(
          "/admin/jobs",
          "POST",
          { action: "sync" },
          login.data.token,
        )
      ).status,
      201,
    );
  } finally {
    await f.db.close();
  }
});
test("sessions store hashes and disabled viewers stay revoked after reactivation", async () => {
  const f = await fixture();
  try {
    const stored = await f.db.query("SELECT token_hash FROM hz_sessions");
    assert.notEqual(stored.rows[0].token_hash, f.admin);
    await f.call(
      "/admin/users",
      "POST",
      { username: "alice", password: "alice-password-123" },
      f.admin,
    );
    const login = await f.call("/login", "POST", {
      username: "alice",
      password: "alice-password-123",
    });
    await f.call("/admin/users/alice", "PATCH", { active: false }, f.admin);
    await f.call("/admin/users/alice", "PATCH", { active: true }, f.admin);
    assert.equal(
      (await f.call("/me", "GET", undefined, login.data.token)).status,
      401,
    );
    const allowed = await f.call("/me", "GET", undefined, f.admin, {
      origin: "https://example.github.io",
    });
    assert.equal(
      allowed.headers.get("access-control-allow-origin"),
      "https://example.github.io",
    );
    assert.equal(allowed.headers.get("cache-control"), "no-store");
    assert.equal(allowed.headers.get("x-content-type-options"), "nosniff");
  } finally {
    await f.db.close();
  }
});
test("missing admin configuration and malformed requests fail closed", async () => {
  const f = await fixture();
  try {
    delete f.env.ADMIN_PASSWORD_HASH;
    assert.equal(
      (
        await f.call("/login", "POST", {
          username: "admin",
          password: "good-password-123",
        })
      ).status,
      401,
    );
    assert.equal((await f.call("/me", "GET", undefined, f.admin)).status, 401);
    assert.equal(
      (await f.call("/agent/jobs", "GET", undefined, "bad-token")).status,
      401,
    );
    assert.equal(
      (
        await f.call(
          "/agent/snapshot",
          "POST",
          { ...snapshot, trade_date: "2026-02-30" },
          "agent-secret",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await f.call(
          "/agent/snapshot",
          "POST",
          {
            ...snapshot,
            daily: { ...snapshot.daily, stats: { api_key: "bad" } },
          },
          "agent-secret",
        )
      ).status,
      400,
    );
  } finally {
    await f.db.close();
  }
});
test("a claimed job cannot be acknowledged after lease expiration", async () => {
  const f = await fixture();
  try {
    await f.call("/admin/jobs", "POST", { action: "sync" }, f.admin);
    const job = (await f.call("/agent/jobs", "GET", undefined, "agent-secret"))
      .data.job;
    f.advance(31 * 60000);
    assert.equal(
      (
        await f.call(
          "/agent/jobs/" + job.id,
          "POST",
          { lease_token: job.lease_token, status: "completed" },
          "agent-secret",
        )
      ).status,
      409,
    );
    assert.equal(
      (await f.call("/admin/jobs", "POST", { action: "sync" }, f.admin)).status,
      201,
    );
    const list = (await f.call("/admin/jobs", "GET", undefined, f.admin)).data
      .jobs;
    assert.equal(list.filter((j) => j.status === "failed").length, 1);
    assert.ok(!JSON.stringify(list).includes(job.lease_token));
  } finally {
    await f.db.close();
  }
});
test("ACK retries are idempotent only for the same terminal status and lease", async () => {
  const f = await fixture();
  try {
    await f.call("/admin/jobs", "POST", { action: "sync" }, f.admin);
    const job = (await f.call("/agent/jobs", "GET", undefined, "agent-secret"))
      .data.job;
    const ack = { lease_token: job.lease_token, status: "completed" };
    assert.equal(
      (await f.call("/agent/jobs/" + job.id, "POST", ack, "agent-secret"))
        .status,
      200,
    );
    assert.equal(
      (await f.call("/agent/jobs/" + job.id, "POST", ack, "agent-secret"))
        .status,
      200,
    );
    assert.equal(
      (
        await f.call(
          "/agent/jobs/" + job.id,
          "POST",
          { ...ack, status: "failed" },
          "agent-secret",
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await f.call(
          "/agent/jobs/" + job.id,
          "POST",
          { ...ack, lease_token: "other" },
          "agent-secret",
        )
      ).status,
      409,
    );
  } finally {
    await f.db.close();
  }
});
test("bridge timestamp and integer outcomes conform to closed snapshot contract", async () => {
  const { validateSnapshot } = await import("../server/snapshot.mjs");
  const s = structuredClone(snapshot);
  s.daily.run_at = "2026-11-30T09:26:48";
  s.daily.stats = {
    candidates: 1,
    passed: 1,
    pushed: 1,
    first_board_count: 1,
    ice_day: false,
  };
  s.daily.market = null;
  s.review.market = null;
  s.review.hit_count = null;
  s.stats.notes = null;
  s.tracking = [
    {
      push_date: "2026-11-30",
      slot: "morning",
      line: "test",
      name: "example",
      code: "000001.SZ",
      board: 1,
      score: 50,
      reason: "test",
      hit: 1,
      promoted: 0,
      settled: true,
      settle_date: "2026-11-30",
    },
  ];
  assert.equal(validateSnapshot(s), true);
  assert.equal(
    validateSnapshot({
      ...s,
      daily: { ...s.daily, stats: { ...s.daily.stats, unexpected: 1 } },
    }),
    false,
  );
});
test("local bridge snapshot validates when available (private fixture is never embedded)", async (t) => {
  let raw;
  try {
    raw = await readFile(
      new URL("../.local/snapshot.json", import.meta.url),
      "utf8",
    );
  } catch (e) {
    if (e.code === "ENOENT") return t.skip("No private local snapshot");
    throw e;
  }
  const { validateSnapshot } = await import("../server/snapshot.mjs");
  assert.equal(validateSnapshot(JSON.parse(raw)), true);
});
