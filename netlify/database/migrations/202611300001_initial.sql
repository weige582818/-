CREATE TABLE hz_users (username text PRIMARY KEY,password_hash text NOT NULL,active boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL);
CREATE TABLE hz_sessions (token_hash text PRIMARY KEY,username text NOT NULL,role text NOT NULL CHECK(role IN ('admin','viewer')),expires_at timestamptz NOT NULL);
CREATE INDEX hz_session_expiry ON hz_sessions(expires_at);
CREATE TABLE hz_login_limits (key text PRIMARY KEY,window_start timestamptz NOT NULL,attempts integer NOT NULL);
CREATE TABLE hz_snapshot (id integer PRIMARY KEY CHECK(id=1),payload jsonb NOT NULL);
CREATE TABLE hz_jobs (id text PRIMARY KEY,action text NOT NULL CHECK(action IN ('sync','morning','review')),status text NOT NULL CHECK(status IN ('pending','running','completed','failed')),created_at timestamptz NOT NULL,updated_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,lease_hash text, message text);
CREATE UNIQUE INDEX hz_one_live_job ON hz_jobs ((true)) WHERE status IN ('pending','running');
