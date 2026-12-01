import {
  randomBytes,
  createHash,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { validateSnapshot } from "./snapshot.mjs";
const scrypt = promisify(scryptCallback);
const digest = (x) => createHash("sha256").update(x).digest("hex");
const token = () => randomBytes(32).toString("hex");
export async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${(await scrypt(password, salt, 64)).toString("hex")}`;
}
async function verify(password, hash) {
  const parts = typeof hash === "string" ? hash.split("$") : [];
  const valid =
    parts.length === 3 &&
    parts[0] === "scrypt" &&
    /^[a-f0-9]{32}$/.test(parts[1]) &&
    /^[a-f0-9]{128}$/.test(parts[2]);
  const actual = await scrypt(password, valid ? parts[1] : "0".repeat(32), 64);
  return valid && timingSafeEqual(actual, Buffer.from(parts[2], "hex"));
}
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (s, m) => {
  throw new ApiError(s, m);
};
const usernameOK = (v) =>
  typeof v === "string" && /^[a-zA-Z0-9_.-]{3,40}$/.test(v);
const object = (v) => v && typeof v === "object" && !Array.isArray(v);
async function body(req, max = 16384) {
  const length = req.headers.get("content-length");
  if (length && Number(length) > max) fail(413, "请求内容过大");
  const reader = req.body?.getReader();
  let size = 0;
  const chunks = [];
  if (reader)
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        fail(413, "请求内容过大");
      }
      chunks.push(Buffer.from(value));
    }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    fail(400, "无效的 JSON");
  }
  if (!object(data)) fail(400, "需要 JSON 对象");
  return data;
}
export function createApp({ db, env = {}, clock = () => Date.now() }) {
  const q = async (sql, p = []) => (await db.query(sql, p)).rows;
  const now = () => new Date(clock());
  const recover = () =>
    q(
      "UPDATE hz_jobs SET status='failed',message='任务已超时，请重新发起',updated_at=$1,lease_hash=NULL WHERE status IN ('pending','running') AND expires_at <= $1",
      [now()],
    );
  const publicJob = "id,action,status,created_at,updated_at,expires_at,message";
  return async function app(req, context = {}) {
    const headers = {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-type": "application/json; charset=utf-8",
      vary: "Origin",
    };
    const response = (data, status = 200) =>
      new Response(JSON.stringify(data), { status, headers });
    try {
      const url = new URL(req.url),
        path = url.pathname.replace(/\/$/, ""),
        method = req.method,
        origin = req.headers.get("origin");
      const allowed = (env.ALLOWED_ORIGINS || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (origin && origin !== url.origin && !allowed.includes(origin))
        fail(403, "来源未获授权");
      if (origin) {
        headers["access-control-allow-origin"] = origin;
        headers["access-control-allow-methods"] = "GET, POST, PATCH, OPTIONS";
        headers["access-control-allow-headers"] = "Authorization, Content-Type";
      }
      if (method === "OPTIONS") return response({ ok: true });
      if (path === "/api/health" && method === "GET")
        return response({ ok: true });
      if (path === "/api/login" && method === "POST") {
        const data = await body(req);
        if (
          !usernameOK(data.username) ||
          typeof data.password !== "string" ||
          data.password.length > 256
        )
          fail(400, "用户名或密码格式无效");
        const time = now(),
          cutoff = new Date(+time - 15 * 60000);
        await q("DELETE FROM hz_login_limits WHERE window_start < $1", [
          new Date(+time - 86400000),
        ]);
        const keys = [
          "ip:" + digest(String(context.ip || "unknown")),
          "user:" + digest(data.username),
        ];
        const limits = await q(
          `INSERT INTO hz_login_limits(key,window_start,attempts) VALUES ($1,$3,1),($2,$3,1) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN hz_login_limits.window_start <= $4 THEN 1 ELSE hz_login_limits.attempts+1 END,window_start=CASE WHEN hz_login_limits.window_start <= $4 THEN $3 ELSE hz_login_limits.window_start END RETURNING key,attempts`,
          [...keys, time, cutoff],
        );
        if (limits.some((r) => r.attempts > (r.key === keys[0] ? 30 : 5)))
          fail(429, "登录尝试过多，请稍后再试");
        const isAdmin = data.username === env.ADMIN_USERNAME;
        const record = isAdmin
          ? null
          : (
              await q(
                "SELECT password_hash,active FROM hz_users WHERE username=$1",
                [data.username],
              )
            )[0];
        const valid = await verify(
          data.password,
          isAdmin ? env.ADMIN_PASSWORD_HASH : record?.password_hash,
        );
        if (
          !valid ||
          (!isAdmin && !record?.active) ||
          (isAdmin && !env.ADMIN_USERNAME)
        )
          fail(401, "用户名或密码错误");
        const raw = token(),
          role = isAdmin ? "admin" : "viewer";
        await q("DELETE FROM hz_sessions WHERE expires_at <= $1", [time]);
        await q(
          "INSERT INTO hz_sessions(token_hash,username,role,expires_at) VALUES($1,$2,$3,$4)",
          [digest(raw), data.username, role, new Date(+time + 12 * 3600000)],
        );
        return response({
          token: raw,
          user: { username: data.username, role },
        });
      }
      const bearer = req.headers
        .get("authorization")
        ?.match(/^Bearer ([^ ]+)$/)?.[1];
      if (path.startsWith("/api/agent/")) {
        if (
          !env.SYNC_TOKEN ||
          !bearer ||
          !timingSafeEqual(
            Buffer.from(digest(bearer)),
            Buffer.from(digest(env.SYNC_TOKEN)),
          )
        )
          fail(401, "代理认证失败");
        if (path === "/api/agent/snapshot" && method === "POST") {
          const data = await body(req, 4 * 1024 * 1024);
          if (!validateSnapshot(data)) fail(400, "快照格式无效");
          await q(
            "INSERT INTO hz_snapshot(id,payload) VALUES(1,$1::jsonb) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload",
            [JSON.stringify(data)],
          );
          return response({ ok: true });
        }
        if (path === "/api/agent/jobs" && method === "GET") {
          await recover();
          const lease = token();
          const rows = await q(
            `UPDATE hz_jobs SET status='running',lease_hash=$1,updated_at=$2,expires_at=$3 WHERE id=(SELECT id FROM hz_jobs WHERE status='pending' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) AND status='pending' RETURNING id,action`,
            [digest(lease), now(), new Date(+now() + 30 * 60000)],
          );
          return response({
            job: rows[0] ? { ...rows[0], lease_token: lease } : null,
          });
        }
        const match = path.match(/^\/api\/agent\/jobs\/([a-f0-9]{64})$/);
        if (match && method === "POST") {
          const data = await body(req);
          if (
            !["completed", "failed"].includes(data.status) ||
            typeof data.lease_token !== "string" ||
            data.lease_token.length > 128 ||
            (data.message !== undefined && typeof data.message !== "string")
          )
            fail(400, "任务回执格式无效");
          const rows = await q(
            `UPDATE hz_jobs SET status=$1,message=$2,updated_at=$3 WHERE id=$4 AND lease_hash=$5 AND ((status='running' AND expires_at > $3) OR status=$1) RETURNING id`,
            [
              data.status,
              data.status === "completed"
                ? "任务已完成"
                : "任务失败，请在本机查看日志",
              now(),
              match[1],
              digest(data.lease_token),
            ],
          );
          if (!rows.length) fail(409, "任务租约无效或已过期");
          return response({ ok: true });
        }
        fail(404, "接口不存在");
      }
      if (!bearer || bearer.length > 256) fail(401, "请先登录");
      const session = (
        await q(
          "SELECT username,role FROM hz_sessions WHERE token_hash=$1 AND expires_at > $2",
          [digest(bearer), now()],
        )
      )[0];
      if (!session) fail(401, "登录已失效");
      if (session.role === "admin") {
        if (session.username !== env.ADMIN_USERNAME || !env.ADMIN_PASSWORD_HASH)
          fail(401, "管理员配置无效");
      } else if (
        !(
          await q(
            "SELECT username FROM hz_users WHERE username=$1 AND active=true",
            [session.username],
          )
        ).length
      )
        fail(401, "账号已停用");
      if (path === "/api/me" && method === "GET")
        return response({ user: session });
      if (path === "/api/logout" && method === "POST") {
        await q("DELETE FROM hz_sessions WHERE token_hash=$1", [
          digest(bearer),
        ]);
        return response({ ok: true });
      }
      if (path === "/api/dashboard" && method === "GET") {
        const row = (await q("SELECT payload FROM hz_snapshot WHERE id=1"))[0];
        if (!row) fail(404, "尚未同步数据");
        return response(row.payload);
      }
      if (path.startsWith("/api/admin/")) {
        if (session.role !== "admin") fail(403, "仅管理员可执行此操作");
        if (path === "/api/admin/users" && method === "GET")
          return response({
            users: await q(
              "SELECT username,active,created_at,'viewer' AS role FROM hz_users ORDER BY created_at DESC",
            ),
          });
        if (path === "/api/admin/users" && method === "POST") {
          const data = await body(req);
          if (
            !usernameOK(data.username) ||
            data.username === env.ADMIN_USERNAME ||
            typeof data.password !== "string" ||
            data.password.length < 12 ||
            data.password.length > 256 ||
            (data.role && data.role !== "viewer")
          )
            fail(400, "用户名或密码格式无效（密码至少 12 位）");
          const rows = await q(
            "INSERT INTO hz_users(username,password_hash,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING username,active,created_at",
            [data.username, await hashPassword(data.password), now()],
          );
          if (!rows.length) fail(409, "用户名已存在");
          return response({ user: { ...rows[0], role: "viewer" } }, 201);
        }
        const match = path.match(/^\/api\/admin\/users\/([^/]+)$/);
        if (match && method === "PATCH") {
          const name = decodeURIComponent(match[1]);
          if (name === env.ADMIN_USERNAME) fail(403, "不能修改管理员");
          const data = await body(req);
          if (typeof data.active !== "boolean")
            fail(400, "active 必须为布尔值");
          const rows = await q(
            "UPDATE hz_users SET active=$1 WHERE username=$2 RETURNING username,active",
            [data.active, name],
          );
          if (!rows.length) fail(404, "用户不存在");
          if (!data.active)
            await q("DELETE FROM hz_sessions WHERE username=$1", [name]);
          return response({ user: { ...rows[0], role: "viewer" } });
        }
        if (path === "/api/admin/jobs") {
          await recover();
          if (method === "GET")
            return response({
              jobs: await q(
                `SELECT ${publicJob} FROM hz_jobs ORDER BY created_at DESC LIMIT 50`,
              ),
            });
          if (method === "POST") {
            const data = await body(req);
            if (!["sync", "morning", "review"].includes(data.action))
              fail(400, "任务类型无效");
            try {
              const rows = await q(
                `INSERT INTO hz_jobs(id,action,status,created_at,updated_at,expires_at) VALUES($1,$2,'pending',$3,$3,$4) RETURNING ${publicJob}`,
                [token(), data.action, now(), new Date(+now() + 24 * 3600000)],
              );
              return response({ job: rows[0] }, 201);
            } catch (e) {
              if (e.code === "23505") fail(409, "已有待执行或运行中的任务");
              throw e;
            }
          }
        }
      }
      fail(404, "接口不存在");
    } catch (e) {
      return response(
        {
          error: {
            code: e.status || 500,
            message: e.status ? e.message : "服务暂时不可用",
          },
        },
        e.status || 500,
      );
    }
  };
}
