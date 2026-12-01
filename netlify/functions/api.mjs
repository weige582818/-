import { getDatabase } from "@netlify/database";
import { createApp } from "../../server/app.mjs";
let handler;
export default async function api(request, context) {
  if (!handler) {
    const env = Object.fromEntries(
      [
        "ADMIN_USERNAME",
        "ADMIN_PASSWORD_HASH",
        "SYNC_TOKEN",
        "ALLOWED_ORIGINS",
      ].map((key) => [
        key,
        globalThis.Netlify?.env?.get(key) ?? process.env[key],
      ]),
    );
    handler = createApp({ db: getDatabase().pool, env });
  }
  return handler(request, context);
}
export const config = { path: "/api/*" };
