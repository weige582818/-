import { API_BASE } from "./config.js";
const $ = (id) => document.getElementById(id);
const base = API_BASE.replace(/\/$/, "");
const configured =
  Boolean(base) ||
  ["localhost", "127.0.0.1"].includes(location.hostname) ||
  location.hostname.endsWith(".netlify.app");
let token = sessionStorage.getItem("hualong.session") || "";
let currentUser = null,
  snapshot = null,
  currentView = "today",
  pickPage = 0,
  historyPage = 0;
const PAGE_SIZE = 25;
const names = {
  today: "今日观察",
  history: "历史推送",
  review: "复盘手记",
  admin: "管理中心",
};
const gateNames = {
  seal_time_max: "封板时间",
  kdj_surge: "KDJ 条件",
  boll_lower_third: "布林位置",
  boll_mid_rising: "布林中轨趋势",
  auction_amount_min: "竞价成交额",
  amount_min: "成交额下限",
  amplitude_max: "振幅上限",
  auction_available: "竞价数据完整性",
  downtrend_rebound: "下跌趋势反弹条件",
  float_cap: "流通市值",
  high_open_resonance: "高开共振条件",
  max_drawdown: "最大回撤",
  price_max: "股价上限",
  shrinking_volume: "缩量条件",
  six_day_surge: "六日涨幅",
  volume_half_prev: "相对前日成交量",
  gap_min: "竞价涨幅下限",
  gap_max: "竞价涨幅上限",
  turnover_min: "换手率下限",
  turnover_max: "换手率上限",
};
const jobNames = { sync: "同步数据", morning: "早盘草稿", review: "复盘草稿" };
const stateNames = {
  pending: "等待本机",
  running: "本机执行中",
  completed: "已完成",
  failed: "失败",
  expired: "已过期",
};
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}
function clear(id) {
  const n = $(id);
  n.replaceChildren();
  return n;
}
const fmt = (v, digits = 0) =>
  typeof v === "number" && Number.isFinite(v)
    ? v.toLocaleString("zh-CN", { maximumFractionDigits: digits })
    : "—";
const pct = (v) => (v == null ? "—" : `${fmt(v, 1)}%`);
const time = (v) =>
  v && !Number.isNaN(new Date(v).getTime())
    ? new Date(v).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";
function message(text, error = false) {
  $("global-message").textContent = text;
  $("global-message").hidden = !text;
  $("global-message").className = "notice" + (error ? " error" : "");
}
async function api(path, body, method) {
  if (!configured)
    throw new Error(
      "云端登录服务尚未连接。网站前端已就绪，请等待管理员完成后端部署。",
    );
  const response = await fetch(base + "/api" + path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("登录服务返回了非预期内容，请稍后重试。");
  }
  if (!response.ok) {
    const e = new Error(
      typeof data.error === "string"
        ? data.error
        : data.error?.message || "请求失败，请稍后重试。",
    );
    e.status = response.status;
    throw e;
  }
  return data;
}
function readableError(error) {
  if (error.name === "TimeoutError") return "连接超时，请检查网络后重试。";
  if (error instanceof TypeError)
    return "无法连接云端服务，请检查网络或后端状态。";
  return error.message;
}
function showLogin() {
  token = "";
  currentUser = null;
  snapshot = null;
  sessionStorage.removeItem("hualong.session");
  $("login-screen").hidden = false;
  $("workspace").hidden = true;
  $("password").value = "";
}
function showWorkspace(user) {
  currentUser = user;
  $("login-screen").hidden = true;
  $("workspace").hidden = false;
  $("account-name").textContent = user.username;
  $("account-role").textContent = user.role === "admin" ? "管理员" : "只读成员";
  $("avatar").textContent = user.username.slice(0, 1).toUpperCase();
  $("admin-nav").hidden = user.role !== "admin";
  setView("today");
}
function setView(view) {
  if (view === "admin" && currentUser?.role !== "admin") return;
  currentView = view;
  document
    .querySelectorAll(".view")
    .forEach((n) => (n.hidden = n.id !== "view-" + view));
  document
    .querySelectorAll("nav [data-view]")
    .forEach((n) => n.classList.toggle("active", n.dataset.view === view));
  $("view-title").textContent = names[view];
  if (view === "admin") loadAdmin();
}
function metric(label, value, note, featured = false) {
  const n = el("div", null, "metric" + (featured ? " featured" : ""));
  n.append(
    el("span", label, "metric-label"),
    el("strong", value, "metric-value"),
    el("span", note, "metric-note"),
  );
  return n;
}
function emptyRow(body, cols, text) {
  const tr = el("tr");
  const td = el("td", text, "empty");
  td.colSpan = cols;
  tr.append(td);
  body.append(tr);
}
function badge(text, cls = "") {
  return el("span", text, "badge " + cls);
}
function stockCell(row) {
  const td = el("td");
  td.append(
    el("strong", row.name || "未命名"),
    el("small", (row.code || "") + (row.industry ? " · " + row.industry : "")),
  );
  return td;
}
function renderToday() {
  const d = snapshot.daily || {},
    r = snapshot.review || {},
    m = r.market || d.market || {},
    s = d.stats || {};
  $("trade-date").textContent = snapshot.trade_date || "—";
  $("review-date").textContent = r.trade_date || "—";
  const quality = [...(snapshot.quality || [])];
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  if (snapshot.trade_date !== today)
    quality.unshift(
      `当前展示 ${snapshot.trade_date} 的竞价记录；尚无今日产物（休市或数据待更新时均可能出现）。`,
    );
  const age = (Date.now() - new Date(snapshot.synced_at).getTime()) / 60000;
  $("sync-status").textContent = Number.isFinite(age)
    ? age > 30
      ? "同步已超 30 分钟 · " + time(snapshot.synced_at)
      : "最近同步 " + time(snapshot.synced_at)
    : "同步时间未知";
  if (age > 30)
    quality.unshift(
      "本机同步已超过 30 分钟。当前展示最后一次有效快照，不能据此认定本机在线。",
    );
  const q = clear("quality");
  if (quality.length) {
    const det = el("details");
    det.append(
      el("summary", `${quality.length} 项数据说明 · 查看日期与统计口径`),
    );
    const ul = el("ul");
    quality.forEach((t) => ul.append(el("li", t)));
    det.append(ul);
    q.append(det);
  }
  $("market-mood").textContent = m.sentiment_label || "市场情绪未提供";
  $("market-caption").textContent =
    `市场数据日期 ${m.trade_date || "未提供"} · 与竞价观察分别标注`;
  const indices = clear("indices");
  (m.index_pct || []).slice(0, 3).forEach((v) => {
    const n = el("div", null, "index-item");
    n.append(
      el("span", v.name),
      el(
        "strong",
        (v.pct > 0 ? "+" : "") + pct(v.pct),
        v.pct >= 0 ? "positive" : "negative",
      ),
    );
    indices.append(n);
  });
  clear("today-metrics").append(
    metric("首板候选", fmt(s.candidates), "竞价观察池", true),
    metric("通过条件", fmt(s.passed), "引擎硬性条件筛选"),
    metric("一进二推送", fmt(s.pushed), "零入选也保留观察结果"),
    metric(
      "市场涨停",
      fmt(m.limit_up_count ?? r.limit_up_total),
      "复盘日 " + (m.trade_date || r.trade_date || "—"),
    ),
  );
  $("morning-report").textContent =
    snapshot.reports?.morning || "尚未生成早盘报告。";
  const counts = new Map();
  (d.picks || []).forEach((p) =>
    (p.gates || [])
      .filter((g) => g.passed === false)
      .forEach((g) => counts.set(g.gate, (counts.get(g.gate) || 0) + 1)),
  );
  const bars = clear("gate-bars");
  [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .forEach(([key, count]) => {
      const n = el("div", null, "gate-row"),
        label = el("div", null, "gate-label");
      label.append(
        el("span", gateNames[key] || key),
        el("strong", count + " 只"),
      );
      const track = el("div", null, "gate-track"),
        progress = el("progress");
      progress.max = (d.picks || []).length || 1;
      progress.value = count;
      progress.setAttribute(
        "aria-label",
        (gateNames[key] || key) + "未通过数量",
      );
      track.append(progress);
      n.append(label, track);
      bars.append(n);
    });
  if (!counts.size) bars.append(el("p", "当前产物未提供未通过明细。", "empty"));
  renderPicks();
  renderHistory();
  renderReview();
}
function renderPicks() {
  if (!snapshot) return;
  const query = $("pick-search").value.trim().toLowerCase(),
    filter = $("pick-filter").value;
  const rows = (snapshot.daily?.picks || []).filter(
    (p) =>
      (!query ||
        [p.name, p.code, p.industry].join(" ").toLowerCase().includes(query)) &&
      (filter === "all" ||
        (filter === "pushed" ? p.pushed === true : p.pushed !== true)),
  );
  pickPage = Math.min(
    pickPage,
    Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1),
  );
  const body = clear("picks-body");
  rows.slice(pickPage * PAGE_SIZE, (pickPage + 1) * PAGE_SIZE).forEach((p) => {
    const tr = el("tr");
    tr.append(
      stockCell(p),
      el(
        "td",
        pct(p.gap_pct),
        p.gap_pct > 0 ? "positive" : p.gap_pct < 0 ? "negative" : "",
      ),
      el("td", fmt(p.score, 1)),
    );
    const td = el("td"),
      failed = (p.gates || []).filter((g) => g.passed === false);
    const b = badge(
      p.pushed
        ? "已推送"
        : failed.length
          ? `${failed.length} 项未通过`
          : "未推送",
      p.pushed ? "good" : "",
    );
    b.title = failed
      .map((g) => (gateNames[g.gate] || g.gate) + "：" + (g.detail || "未通过"))
      .join("\n");
    td.append(b);
    if (failed[0])
      td.append(el("small", gateNames[failed[0].gate] || failed[0].gate));
    tr.append(td);
    body.append(tr);
  });
  if (!rows.length) emptyRow(body, 4, "没有符合筛选条件的候选。");
  $("pick-count").textContent = rows.length + " 只";
  $("picks-page").textContent = rows.length
    ? `${pickPage + 1} / ${Math.ceil(rows.length / PAGE_SIZE)}`
    : "0 / 0";
  $("picks-prev").disabled = pickPage === 0;
  $("picks-next").disabled = (pickPage + 1) * PAGE_SIZE >= rows.length;
}
function renderHistory() {
  if (!snapshot) return;
  const query = $("history-search").value.trim().toLowerCase(),
    line = $("history-line").value,
    date = $("history-date").value;
  const rows = (snapshot.tracking || []).filter(
    (r) =>
      (!query || [r.name, r.code].join(" ").toLowerCase().includes(query)) &&
      (line === "all" || r.line === line) &&
      (!date || r.push_date === date),
  );
  const settled = rows.filter(
      (r) => r.settled === true && [0, 1].includes(r.hit),
    ),
    hits = settled.filter((r) => r.hit === 1).length;
  const promoted = rows.filter(
    (r) => r.settled === true && [0, 1].includes(r.promoted),
  );
  clear("history-metrics").append(
    metric("跟踪记录", fmt(rows.length), "当前筛选范围", true),
    metric("已结算样本", fmt(settled.length), "包含有效封板结果"),
    metric(
      "次日封板率",
      settled.length ? pct((hits / settled.length) * 100) : "—",
      `${hits} 命中 / ${settled.length} 样本`,
    ),
    metric(
      "严格晋级率",
      promoted.length
        ? pct(
            (promoted.filter((r) => r.promoted === 1).length /
              promoted.length) *
              100,
          )
        : "—",
      `${promoted.length} 条有效晋级样本`,
    ),
  );
  historyPage = Math.min(
    historyPage,
    Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1),
  );
  const body = clear("history-body");
  rows
    .slice(historyPage * PAGE_SIZE, (historyPage + 1) * PAGE_SIZE)
    .forEach((r) => {
      const tr = el("tr");
      tr.append(
        el("td", r.push_date),
        stockCell(r),
        el("td", `${r.line || "—"} · ${r.board ?? "—"}板`),
        el("td", fmt(r.score, 1)),
      );
      for (const field of ["hit", "promoted"]) {
        const td = el("td");
        td.append(
          badge(
            r.settled && [0, 1].includes(r[field])
              ? r[field] === 1
                ? "是"
                : "否"
              : "待结算",
            r.settled && r[field] === 1 ? "good" : !r.settled ? "warn" : "",
          ),
        );
        tr.append(td);
      }
      tr.title = r.reason || "";
      body.append(tr);
    });
  if (!rows.length) emptyRow(body, 6, "当前范围暂无推送记录。");
  $("history-count").textContent = rows.length + " 条";
  $("history-page").textContent = rows.length
    ? `${historyPage + 1} / ${Math.ceil(rows.length / PAGE_SIZE)}`
    : "0 / 0";
  $("history-prev").disabled = historyPage === 0;
  $("history-next").disabled = (historyPage + 1) * PAGE_SIZE >= rows.length;
}
function renderReview() {
  const s = snapshot.stats || {};
  $("full-report").textContent =
    snapshot.reports?.[
      document.querySelector("[data-report].active")?.dataset.report || "review"
    ] || "尚未生成报告。";
  $("stats-period").textContent =
    (s.from_date || "未知") + " — " + (s.to_date || "未知");
  clear("engine-metrics").append(
    metric("统计样本", fmt(s.pushed), "仅对应上述存档区间"),
    metric("引擎命中率", pct(s.hit_rate_pct), "原统计产物口径"),
    metric("引擎平均收益", pct(s.mean_pct), "历史统计，非当前预期"),
    metric("当前跟踪收益", "未提供", "封板率不替代收益率"),
  );
  const notes = clear("stats-notes");
  (Array.isArray(s.notes) ? s.notes : s.notes ? [s.notes] : []).forEach((t) =>
    notes.append(el("li", t)),
  );
  const body = clear("review-history");
  (snapshot.history || []).forEach((r) => {
    const tr = el("tr");
    tr.append(
      el("td", r.trade_date),
      el("td", fmt(r.pushed_count)),
      el("td", fmt(r.hit_count)),
      el("td", pct(r.hit_rate_pct)),
    );
    body.append(tr);
  });
  if (!snapshot.history?.length) emptyRow(body, 4, "暂无历史复盘文件。");
}
async function loadDashboard() {
  $("loading").hidden = false;
  try {
    snapshot = await api("/dashboard");
    renderToday();
    message("");
  } catch (e) {
    if (e.status === 401) {
      showLogin();
      $("login-error").textContent = "登录已失效，请重新登录。";
    } else
      message(
        e.status === 404
          ? "尚无云端快照，请由管理员同步本机数据。"
          : readableError(e),
        true,
      );
  } finally {
    $("loading").hidden = true;
  }
}
async function loadAdmin() {
  if (currentUser?.role !== "admin") return;
  try {
    const [u, j] = await Promise.all([api("/admin/users"), api("/admin/jobs")]);
    const users = clear("users-body");
    u.users.forEach((v) => {
      const tr = el("tr");
      tr.append(
        el("td", v.username),
        el("td", v.role === "admin" ? "管理员" : "只读成员"),
        el("td", v.active ? "启用" : "停用"),
      );
      const td = el("td");
      if (v.role !== "admin") {
        const b = el("button", v.active ? "停用" : "启用", "outline small");
        b.addEventListener("click", async () => {
          b.disabled = true;
          try {
            await api(
              "/admin/users/" + encodeURIComponent(v.username),
              { active: !v.active },
              "PATCH",
            );
            await loadAdmin();
            message("成员状态已更新。");
          } catch (e) {
            message(readableError(e), true);
            b.disabled = false;
          }
        });
        td.append(b);
      }
      tr.append(td);
      users.append(tr);
    });
    if (!u.users.length) emptyRow(users, 4, "尚未创建成员账号。");
    const jobs = clear("jobs-body");
    j.jobs.forEach((v) => {
      const tr = el("tr");
      tr.append(
        el("td", time(v.created_at)),
        el("td", jobNames[v.action] || v.action),
        el("td", stateNames[v.status] || v.status),
        el("td", v.message || "—"),
      );
      jobs.append(tr);
    });
    if (!j.jobs.length) emptyRow(jobs, 4, "暂无任务。");
  } catch (e) {
    if (e.status === 401) {
      showLogin();
      return;
    }
    message(readableError(e), true);
  }
}
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  $("login-button").disabled = true;
  try {
    const data = await api("/login", {
      username: $("username").value.trim(),
      password: $("password").value,
    });
    token = data.token;
    sessionStorage.setItem("hualong.session", token);
    $("password").value = "";
    showWorkspace(data.user);
    await loadDashboard();
  } catch (error) {
    $("login-error").textContent = readableError(error);
  } finally {
    $("login-button").disabled = false;
  }
});
$("logout").addEventListener("click", async () => {
  try {
    await api("/logout", {});
    showLogin();
  } catch (e) {
    message("退出失败，请重试：" + readableError(e), true);
  }
});
$("refresh").addEventListener("click", async () => {
  const b = $("refresh");
  b.disabled = true;
  await loadDashboard();
  if (currentView === "admin") await loadAdmin();
  b.disabled = false;
});
document
  .querySelectorAll("[data-view]")
  .forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
for (const id of ["pick-search", "pick-filter"])
  $(id).addEventListener("input", () => {
    pickPage = 0;
    renderPicks();
  });
for (const id of ["history-search", "history-line", "history-date"])
  $(id).addEventListener("input", () => {
    historyPage = 0;
    renderHistory();
  });
$("clear-history").addEventListener("click", () => {
  $("history-search").value = "";
  $("history-line").value = "all";
  $("history-date").value = "";
  historyPage = 0;
  renderHistory();
});
for (const [prefix, fn] of [
  ["picks", renderPicks],
  ["history", renderHistory],
])
  for (const [dir, delta] of [
    ["prev", -1],
    ["next", 1],
  ])
    $(prefix + "-" + dir).addEventListener("click", () => {
      if (prefix === "picks") pickPage += delta;
      else historyPage += delta;
      fn();
    });
document.querySelectorAll("[data-report]").forEach((b) =>
  b.addEventListener("click", () => {
    document
      .querySelectorAll("[data-report]")
      .forEach((x) => x.classList.toggle("active", x === b));
    if (snapshot) renderReview();
  }),
);
document.querySelectorAll("[data-job]").forEach((b) =>
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await api("/admin/jobs", { action: b.dataset.job });
      message("任务已提交，等待本机领取。请稍后点击刷新查看结果。");
      await loadAdmin();
    } catch (e) {
      message(readableError(e), true);
    } finally {
      b.disabled = false;
    }
  }),
);
$("user-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const b = e.target.querySelector("button");
  b.disabled = true;
  try {
    await api("/admin/users", {
      username: $("new-username").value.trim(),
      password: $("new-password").value,
    });
    e.target.reset();
    await loadAdmin();
    message("成员账号已创建，权限为只读。");
  } catch (error) {
    message(readableError(error), true);
  } finally {
    b.disabled = false;
  }
});
if (!configured) {
  $("connection-note").hidden = false;
  $("connection-note").textContent =
    "网站前端已就绪。云端登录服务等待管理员完成部署，暂时无法登录。";
  $("login-button").disabled = true;
}
if (token && configured) {
  try {
    const data = await api("/me");
    showWorkspace(data.user);
    await loadDashboard();
  } catch (e) {
    showLogin();
    $("login-error").textContent =
      e.status === 401 ? "登录已失效，请重新登录。" : readableError(e);
  }
}
