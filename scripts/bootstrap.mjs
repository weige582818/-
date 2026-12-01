import { mkdir, writeFile, readFile, chmod } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { hashPassword } from "../server/app.mjs";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const local = join(root, ".local");
await mkdir(local, { recursive: true, mode: 0o700 });
let env;
try {
  env = JSON.parse(await readFile(join(local, "env.json"), "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
  const password = randomBytes(18).toString("base64url");
  env = {
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD_HASH: await hashPassword(password),
    SYNC_TOKEN: randomBytes(32).toString("hex"),
    ALLOWED_ORIGINS: "https://weige582818.github.io",
  };
  await writeFile(join(local, "env.json"), JSON.stringify(env, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  await writeFile(
    join(local, "管理员登录信息.txt"),
    `化龙真经\n账号：admin\n密码：${password}\n\n仅本机保存，请勿上传或分享此文件。云端部署后使用同一账号。\n`,
    { mode: 0o600, flag: "wx" },
  );
}
try {
  await readFile(join(local, "bridge.json"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
  await writeFile(
    join(local, "bridge.json"),
    JSON.stringify(
      {
        api_base: "http://127.0.0.1:4318",
        sync_token: env.SYNC_TOKEN,
        data_root: join(homedir(), "xlp-data"),
        engine_root: join(
          homedir(),
          "AI_Workspace/stock_system/skills/xunlongjue",
        ),
      },
      null,
      2,
    ),
    { mode: 0o600, flag: "wx" },
  );
}
await chmod(local, 0o700);
console.log(
  "本机配置已就绪；登录信息保存在 .local/管理员登录信息.txt，未输出密码。",
);
