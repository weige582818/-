# 化龙真经

市场观察、历史推送与复盘研究台。普通成员登录后只读，管理员可创建/停用成员并请求本机同步或生成草稿。

本项目基于[寻龙诀 PRO](https://68110923.github.io/xunlongjue-doc/)二次开发。此仓库仅包含独立编写的展示与接入代码，不分发原引擎、原始数据或账号凭据。研究工具不构成投资建议。

## 运行

需要 Node.js 22+、Python 3.10+（本机桥接适用于 macOS）。

```sh
npm ci
node scripts/bootstrap.mjs
npm start
```

打开 http://127.0.0.1:4318 。管理员登录信息保存在本机 `.local/管理员登录信息.txt`，权限 0600；该目录不进入 Git。

本机首次导入（不发消息）：

```sh
python3 scripts/bridge.py --dry-run --output .local/snapshot.json
python3 scripts/bridge.py
```

默认读取 `~/xlp-data` 和 `~/AI_Workspace/stock_system/skills/xunlongjue`。修改路径请编辑 `.local/bridge.json`。本地数据库保存在 `.local/database`，与云端分离。

## GitHub 部署

前端仓库：https://github.com/weige582818/-

GitHub Pages 只发布从 `public/` 生成的 `gh-pages` 分支。仓库 Settings → Pages → Source 选择 Deploy from a branch，分支 `gh-pages`、目录 `/ (root)`。发布脚本先验证测试，再更新该分支。

当前 GitHub 登录没有 workflow 权限，因此自动 Actions 工作流保留在 `docs/deployment/pages-workflow.yml` 作为可选模板，未安装到 `.github/workflows`。

网站入口：https://weige582818.github.io/-/

后端及备用入口：https://hualong-zhenjing.netlify.app/

前端 `public/config.js` 中的 `API_BASE` 指向已部署的 HTTPS 后端。为空时，GitHub Pages 明确显示“后端待连接”并禁用登录，不会伪造数据或本地放行。

## 云端后端

后端使用 Netlify Functions 与 Netlify Database（Postgres）。连接同一 GitHub 仓库，发布目录 `public`，无需前端构建命令。`@netlify/database` 及 `netlify/database/migrations` 用于数据库自动配置与迁移，需账号支持该服务。

首次部署前，将 `.local/env.json` 中四个值设置为 Netlify **Functions** 环境变量：

- `ADMIN_USERNAME`
- `ADMIN_PASSWORD_HASH`（scrypt 摘要，不是明文密码）
- `SYNC_TOKEN`（仅本机桥接和后端持有）
- `ALLOWED_ORIGINS`（`https://weige582818.github.io`，多个来源用英文逗号分隔）

当前免费团队使用默认 All scopes，并将密码摘要和同步令牌仅设为 production；高级细分作用域/Secrets Controller 不适用时，不启用付费升级。环境变量不进入网页构建产物。环境变量变更后重新部署。将部署地址写入 `public/config.js` 与 `.local/bridge.json` 的 `api_base`，例如 `https://项目名.netlify.app`（不带 `/api`）。当前 CSP 允许 Netlify 域名；自定义域名部署时同时更新 `public/index.html` 的 `connect-src`。

确认后端可用后：

```sh
python3 scripts/install_bridge.py
```

安装器先校验 HTTPS 健康接口并成功同步，再安装 `com.hualong-zhenjing.sync` LaunchAgent。运行脚本、私有配置、草稿和日志保存在 `~/Library/Application Support/HualongZhenjing/`，避免 macOS 限制后台程序访问外接盘。更新桥接代码或 `.local/bridge.json` 后，重新执行安装器以更新运行副本。

每分钟检查任务，快照内容变化时上传；无变化每 15 分钟更新一次同步时间。电脑睡眠或离线时，云端保留最后快照，页面在同步超 30 分钟后提示。原 Hermes cron/launchd 不作改动。

停止同步：

```sh
launchctl bootout gui/$(id -u)/com.hualong-zhenjing.sync
```

## 管理权限

- 无开放注册；管理员创建的账号固定为 viewer。
- 账号停用会撤销登录会话；管理员凭据仅由服务器配置决定。
- 管理员任务仅支持 `sync`、`morning`、`review`。
- `morning/review` 调用已安装引擎的 `push_daily.py --no-track --slot ...`，草稿只写本项目 `.local/`，不发送消息、不重新选票、不修改历史记录。
- 任务只有一条可处于等待/运行状态；等待 24 小时或执行 30 分钟后过期失败，可重新发起。
- 所有私有数据由后端认证后返回，静态页面和仓库都不包含真实快照。

## 统计口径

保留引擎评分与筛选条件，不重新计算策略。历史跟踪采用 `(日期, 时段, 线路, 代码)` 去重，优先保留已有结算记录。页面“次日封板率”“严格晋级率”只按当前筛选范围内已结算且有结果的记录计算，不代表消息送达率或收益。引擎统计文件有独立截止日期；未提供收益时显示“未提供”。

日报、复盘、统计分别标日期；一进二没有入选时仍显示候选数和未通过条件。原报告作为日期相关快照保留，不把旧文本解释成当前状态。

## 验证

```sh
npm test
python3 -m unittest discover -s tests -p 'test_*.py'
node --check public/app.js
```

后端测试使用真实 PostgreSQL 兼容 PGlite 引擎和迁移，覆盖权限、会话撤销、登录限流、坏快照保护、任务认领和回执重试。`.local` 里的真实数据只用于本机集成验证，不是测试提交内容。
