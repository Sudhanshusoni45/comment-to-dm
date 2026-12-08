-- Rules: which keyword on which post gets which link. media_id NULL = the default for posts without their own rule.
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT,
  media_id TEXT,
  permalink TEXT,
  posted_at INTEGER,
  keywords TEXT NOT NULL,                     -- JSON list, e.g. ["prompt"]
  link TEXT,
  message TEXT,                               -- the final DM; NULL = the link_text setting; {link} is replaced
  require_follow INTEGER NOT NULL DEFAULT 1,
  public_reply INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS rules_media ON rules(media_id, active);

-- One row per matching comment: the dedup key and where that person is in the flow.
-- status: new → sending → asked → need_follow → sent; or retry / error / expired
CREATE TABLE IF NOT EXISTS deliveries (
  comment_id TEXT PRIMARY KEY,
  rule_id INTEGER,
  media_id TEXT,
  user_id TEXT,                               -- their Instagram-scoped id (the same one their DMs come from)
  username TEXT,
  text TEXT,
  dm TEXT,                                    -- the link message, fixed when the comment came in
  gate INTEGER,                               -- 1 = follow check before the link
  public_reply INTEGER,
  status TEXT,
  tries INTEGER DEFAULT 0,
  follow_checks INTEGER DEFAULT 0,
  error TEXT,
  replied INTEGER DEFAULT 0,
  commented_at INTEGER,
  created_at INTEGER,
  asked_at INTEGER,
  last_in_at INTEGER,                         -- their latest message we acted on
  sent_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS deliveries_status ON deliveries(status, created_at);
CREATE INDEX IF NOT EXISTS deliveries_user ON deliveries(user_id, status);

-- Small settings store: the refreshed token, our account id and name, DM texts, cursors.
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
