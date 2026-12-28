'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  original_name TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  ext TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('website','software')),
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  platform TEXT CHECK (platform IS NULL OR platform IN ('android','windows')),
  version TEXT NOT NULL DEFAULT '',
  category_id INTEGER,
  tags TEXT NOT NULL DEFAULT '[]',
  featured INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  file_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT,
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_resources_public ON resources(status, type, updated_at);
CREATE INDEX IF NOT EXISTS idx_resources_category ON resources(category_id);
CREATE INDEX IF NOT EXISTS idx_resources_file ON resources(file_id);
-- 第三轮：资源修改记录。只保存白名单字段差异，不接收客户端 actor。
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id INTEGER,
  actor TEXT NOT NULL DEFAULT 'system',
  actor_type TEXT NOT NULL DEFAULT 'admin',
  source TEXT NOT NULL CHECK (source IN ('admin','submission','cli','system')),
  action TEXT NOT NULL,
  changes TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_resource ON audit_logs(resource_id, id);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action, id);
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  blocked_until INTEGER NOT NULL DEFAULT 0
);
-- 个人投稿：附件在审核通过前只存在私有目录，表里保存私有文件名与原始元数据。
CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_code TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('website','software')),
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  platform TEXT CHECK (platform IS NULL OR platform IN ('android','windows')),
  version TEXT NOT NULL DEFAULT '',
  category_slug TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  contact_name TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL DEFAULT '',
  consent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  file_path TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  file_sha256 TEXT NOT NULL DEFAULT '',
  file_ext TEXT NOT NULL DEFAULT '',
  file_id TEXT,
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT,
  reviewed_by TEXT,
  resource_id INTEGER,
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status, created_at);
`;

// 添加式迁移：只加表/索引/列，不删列不改老表，老库升级后原管理员、资源、附件都保持原样。
const SCHEMA_VERSION = 18;

// 本轮新增的资源列：官网与 B 站教程资料。老库用 ALTER TABLE 逐列补齐，可重复执行。
const RESOURCE_EXTRA_COLUMNS = [
  ['official_url', 'TEXT'],
  ['tutorial_url', 'TEXT'],
  ['tutorial_title', 'TEXT'],
  ['tutorial_author', 'TEXT'],
  ['tutorial_likes', 'INTEGER'],
  ['tutorial_checked_at', 'TEXT'],
  ['version_source', 'TEXT'],
  ['tutorial_kind', 'TEXT'],
  // 第二轮：内容价值字段。全部带默认值，旧条目无需回填即可读取。
  ['audience', "TEXT NOT NULL DEFAULT '[]'"],
  ['recommendation', "TEXT NOT NULL DEFAULT ''"],
  ['pricing_type', "TEXT NOT NULL DEFAULT 'unknown'"],
  ['pricing_note', "TEXT NOT NULL DEFAULT ''"],
  ['limitations', "TEXT NOT NULL DEFAULT ''"],
  ['verified_at', "TEXT NOT NULL DEFAULT ''"],
  ['verification_state', "TEXT NOT NULL DEFAULT 'pending'"],
  ['sources', "TEXT NOT NULL DEFAULT '[]'"],
  // 第三轮：软删除。deleted_at 非空即回收站，公开查询一律排除。
  ['deleted_at', 'TEXT'],
  ['deleted_by', "TEXT NOT NULL DEFAULT ''"],
];

function createResourceIconsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS resource_icons (
      resource_id INTEGER PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'uploaded' CHECK (source IN ('uploaded','legacy')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_icons_file ON resource_icons(file_name);
    -- 原有图标（历史私有真实图标迁移时固定下来的一份），用于“恢复原有图标”；
    -- 只增不减：后台替换/移除都不影响这一行，文件也因此不会被清理。
    CREATE TABLE IF NOT EXISTS resource_icon_originals (
      resource_id INTEGER PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_icon_originals_file ON resource_icon_originals(file_name);
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(resource_icons)').all().map(c=>c.name));
  for (const name of ['source_url','source_page','fetched_at']) {
    if (!columns.has(name)) db.exec(`ALTER TABLE resource_icons ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  }
}

/**
 * 资源留言（第九轮）。
 * - comments：一条留言一行。状态机 pending → approved/rejected，approved → hidden，任意 → trashed，
 *   trashed 恢复一律回到 pending（重新审核）。status_before_trash 只为后台展示回收来源。
 * - comment_rate：持久限速计数。key 是「服务端秘密 + IP」的有期 HMAC，不保存明文 IP；
 *   行上带 expires_at，写入时顺手清理过期行，保证有界。
 * 两张表都只新增，不影响既有资源/图标/投稿数据。
 */
function createCommentsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      resource_id INTEGER NOT NULL,
      nickname TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected','hidden','trashed')),
      reject_reason TEXT NOT NULL DEFAULT '',
      status_before_trash TEXT NOT NULL DEFAULT '',
      reply_body TEXT NOT NULL DEFAULT '',
      reply_at TEXT,
      reply_by TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT,
      reviewed_by TEXT NOT NULL DEFAULT '',
      ip_tag TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_comments_public ON comments(resource_id, status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status, id DESC);
    CREATE TABLE IF NOT EXISTS comment_rate (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0,
      first_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comment_rate_expiry ON comment_rate(expires_at);
    CREATE TABLE IF NOT EXISTS internal_secrets (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

function migrateResourceColumns() {
  const existing = new Set(db.prepare('PRAGMA table_info(resources)').all().map((row) => row.name));
  for (const [name, type] of RESOURCE_EXTRA_COLUMNS) {
    if (existing.has(name)) continue;
    db.exec(`ALTER TABLE resources ADD COLUMN ${name} ${type};`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_resources_deleted ON resources(deleted_at);');
}

/**
 * 免注册访客身份（第十轮）。
 * - visitors：一条身份一行。nickname 是展示名（也是留言署名），nickname_key 是 NFKC + 大小写折叠 +
 *   空白压缩后的唯一键；public_id 是对外的随机标识（与自增 id 分离）。
 * - visitor_sessions：浏览器会话，cookie 里只放 256 位随机值，表里存 sha256。
 * - visitor_credentials：恢复凭证的哈希（一条身份最多一条有效记录，再生成即覆盖 = 旧凭证失效）。
 * - visitor_avatar_stage：头像暂存，token 绑定创建流程或当前会话，有期。
 * 全部只新增，老库升级后既有资源/管理员/投稿/公告/旧留言保持原样。
 */
function createVisitorsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS visitors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id TEXT NOT NULL UNIQUE,
      nickname TEXT NOT NULL,
      nickname_key TEXT NOT NULL UNIQUE,
      bio TEXT NOT NULL DEFAULT '',
      avatar_kind TEXT NOT NULL DEFAULT 'auto' CHECK (avatar_kind IN ('auto','builtin','upload')),
      avatar_key TEXT NOT NULL DEFAULT '',
      avatar_file TEXT NOT NULL DEFAULT '',
      avatar_mime TEXT NOT NULL DEFAULT '',
      avatar_sha256 TEXT NOT NULL DEFAULT '',
      avatar_updated_at TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','banned')),
      ban_reason TEXT NOT NULL DEFAULT '',
      banned_at TEXT,
      -- 第十二轮：新身份首次欢迎。创建时写 1，由欢迎层原子领取后清零。
      -- 老库升级时该列默认 0，既有访客自动视为已展示，不会补播。
      welcome_pending INTEGER NOT NULL DEFAULT 0,
      welcome_claimed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_visitors_status ON visitors(status, id DESC);

    CREATE TABLE IF NOT EXISTS visitor_sessions (
      id TEXT PRIMARY KEY,
      visitor_id INTEGER NOT NULL,
      csrf TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      ip_tag TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (visitor_id) REFERENCES visitors(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_visitor_sessions_visitor ON visitor_sessions(visitor_id);

    CREATE TABLE IF NOT EXISTS visitor_credentials (
      visitor_id INTEGER PRIMARY KEY,
      hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (visitor_id) REFERENCES visitors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS visitor_avatar_stage (
      token TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('create','session')),
      owner TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_visitor_avatar_stage_expiry ON visitor_avatar_stage(expires_at);
  `);
}

/**
 * 访客表补「首次欢迎」列（第十二轮）。
 * 只加列、带默认值：老库升级后既有访客的 welcome_pending = 0（= 已展示），
 * 不会被补播欢迎；可重复执行。
 */
function migrateVisitorWelcomeColumns() {
  const columns = new Set(db.prepare('PRAGMA table_info(visitors)').all().map((row) => row.name));
  if (!columns.has('welcome_pending')) {
    db.exec('ALTER TABLE visitors ADD COLUMN welcome_pending INTEGER NOT NULL DEFAULT 0;');
  }
  if (!columns.has('welcome_claimed_at')) {
    db.exec('ALTER TABLE visitors ADD COLUMN welcome_claimed_at TEXT;');
  }
}

/** 留言表补 visitor_id：老匿名留言留空，永不被认领。 */
function migrateCommentColumns() {
  const columns = new Set(db.prepare('PRAGMA table_info(comments)').all().map((row) => row.name));
  if (!columns.has('visitor_id')) db.exec('ALTER TABLE comments ADD COLUMN visitor_id INTEGER;');
  db.exec('CREATE INDEX IF NOT EXISTS idx_comments_visitor ON comments(visitor_id, id DESC);');
}

/** 管理员多账号与角色扩展（v17）：admin 自动标记为总管理员 super。 */
function migrateAdminColumns() {
  const columns = new Set(db.prepare('PRAGMA table_info(admins)').all().map((row) => row.name));
  if (!columns.has('role')) db.exec("ALTER TABLE admins ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';");
  if (!columns.has('display_name')) db.exec("ALTER TABLE admins ADD COLUMN display_name TEXT NOT NULL DEFAULT '';");
  if (!columns.has('status')) db.exec("ALTER TABLE admins ADD COLUMN status TEXT NOT NULL DEFAULT 'active';");
  if (!columns.has('last_login_at')) db.exec('ALTER TABLE admins ADD COLUMN last_login_at TEXT;');
  db.exec("UPDATE admins SET role = 'super' WHERE LOWER(username) = 'admin' AND role != 'super';");
}

/** 管理员团队聊天多媒体与永久保存扩展（v18）。 */
function migrateAdminChatColumns() {
  const columns = new Set(db.prepare('PRAGMA table_info(admin_messages)').all().map((row) => row.name));
  if (!columns.has('msg_type')) db.exec("ALTER TABLE admin_messages ADD COLUMN msg_type TEXT NOT NULL DEFAULT 'text';");
  if (!columns.has('media_file')) db.exec("ALTER TABLE admin_messages ADD COLUMN media_file TEXT NOT NULL DEFAULT '';");
  if (!columns.has('media_mime')) db.exec("ALTER TABLE admin_messages ADD COLUMN media_mime TEXT NOT NULL DEFAULT '';");
  if (!columns.has('media_name')) db.exec("ALTER TABLE admin_messages ADD COLUMN media_name TEXT NOT NULL DEFAULT '';");
  if (!columns.has('media_size')) db.exec('ALTER TABLE admin_messages ADD COLUMN media_size INTEGER NOT NULL DEFAULT 0;');
  if (!columns.has('is_pinned')) db.exec('ALTER TABLE admin_messages ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0;');
  if (!columns.has('pinned_by')) db.exec('ALTER TABLE admin_messages ADD COLUMN pinned_by INTEGER;');
  if (!columns.has('pinned_at')) db.exec('ALTER TABLE admin_messages ADD COLUMN pinned_at TEXT;');
  db.exec('CREATE INDEX IF NOT EXISTS idx_admin_messages_retention ON admin_messages(is_pinned, created_at);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_admin_messages_channel_time ON admin_messages(channel, created_at);');
}

const DEFAULT_SETTINGS = {
  siteName: '拾用',
  tagline: '网站与软件目录',
  description: '查找网站与 Windows、Android、macOS、Linux、iOS 软件，了解用途，再前往官网',
  announcement: '',
};

// B1-R4：旧版站点描述只提 Android、Windows，与实际支持的五个平台不一致。
// 只把「仍是旧默认值」的行升级成新默认值，管理员自定义过的文案保持不动。
const LEGACY_SITE_DESCRIPTION = '查找网站与 Android、Windows 软件，了解用途，再前往官网';

const DEFAULT_CATEGORIES = [
  { name: '效率工具', slug: 'productivity', sortOrder: 10 },
  { name: '学习资料', slug: 'learning', sortOrder: 20 },
  { name: '设计资源', slug: 'design', sortOrder: 30 },
  { name: '开发工具', slug: 'development', sortOrder: 40 },
  { name: '系统工具', slug: 'system', sortOrder: 50 },
  { name: '影音图像', slug: 'media', sortOrder: 60 },
];

let db = null;
let currentDbPath = null;

function ensureDirs() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  fs.mkdirSync(config.privateUploadsDir, { recursive: true });
}

function initDb(options = {}) {
  ensureDirs();
  const dbPath = options.dbPath || config.dbPath;
  if (db && currentDbPath === dbPath) return db;
  if (db) closeDb();
  db = new DatabaseSync(dbPath);
  currentDbPath = dbPath;
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  db.exec(require('./traffic').schema);
  migrateResourceColumns();
  createResourceIconsTable();
  createCommentsTable();
  createVisitorsTable();
  migrateVisitorWelcomeColumns();
  migrateCommentColumns();
  db.exec(`
    CREATE TABLE IF NOT EXISTS resource_platforms (
      resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
      platform TEXT NOT NULL CHECK(platform IN ('windows','android','macos','linux','ios')),
      url TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(resource_id,platform)
    );
    CREATE INDEX IF NOT EXISTS idx_resource_platform ON resource_platforms(platform,resource_id);
    CREATE TABLE IF NOT EXISTS visitor_favorites (
      visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
      saved_name TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(visitor_id,resource_id)
    );
    CREATE INDEX IF NOT EXISTS idx_visitor_favorites_created ON visitor_favorites(created_at, resource_id);
    CREATE TABLE IF NOT EXISTS resource_ratings (
      visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
      score INTEGER NOT NULL CHECK (score >= 1 AND score <= 5),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (visitor_id, resource_id)
    );
    CREATE INDEX IF NOT EXISTS idx_resource_ratings_resource ON resource_ratings(resource_id, score);
    CREATE TABLE IF NOT EXISTS visitor_preferences (
      visitor_id INTEGER PRIMARY KEY REFERENCES visitors(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1,
      platforms TEXT NOT NULL DEFAULT '[]',
      categories TEXT NOT NULL DEFAULT '[]',
      goals TEXT NOT NULL DEFAULT '[]',
      free_only INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS visitor_collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      private_note TEXT NOT NULL DEFAULT '',
      is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
      published_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_visitor_collections_owner ON visitor_collections(visitor_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS visitor_collection_items (
      collection_id INTEGER NOT NULL REFERENCES visitor_collections(id) ON DELETE CASCADE,
      resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL,
      PRIMARY KEY (collection_id, resource_id)
    );
    CREATE INDEX IF NOT EXISTS idx_visitor_collection_items_order ON visitor_collection_items(collection_id, position ASC, added_at ASC);
    CREATE TABLE IF NOT EXISTS missing_resource_gaps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term_key TEXT NOT NULL UNIQUE,
      display_term TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'search_miss' CHECK (source IN ('search_miss', 'feedback')),
      hit_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'ignored', 'merged', 'drafted')),
      merged_into_id INTEGER REFERENCES missing_resource_gaps(id) ON DELETE SET NULL,
      draft_submission_id INTEGER,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gaps_status_hits ON missing_resource_gaps(status, hit_count DESC, last_seen_at DESC);
    CREATE TABLE IF NOT EXISTS missing_resource_gap_hits (
      gap_id INTEGER NOT NULL REFERENCES missing_resource_gaps(id) ON DELETE CASCADE,
      fp_hash TEXT NOT NULL,
      hit_day TEXT NOT NULL,
      PRIMARY KEY (gap_id, fp_hash, hit_day)
    );
    CREATE TABLE IF NOT EXISTS developer_promos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      product_url TEXT NOT NULL,
      developer_claim TEXT NOT NULL,
      free_scope TEXT NOT NULL,
      asset_license TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','changes_requested','approved','rejected','withdrawn')),
      review_note TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dev_promos_status ON developer_promos(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS sponsor_placements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      target_url TEXT NOT NULL,
      slot_key TEXT NOT NULL DEFAULT 'home_banner',
      badge_label TEXT NOT NULL DEFAULT '赞助',
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','withdrawn')),
      created_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sponsors_active ON sponsor_placements(status, starts_at, ends_at);
    CREATE TABLE IF NOT EXISTS vendor_inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_name TEXT NOT NULL,
      product_name TEXT NOT NULL,
      product_url TEXT NOT NULL DEFAULT '',
      coop_type TEXT NOT NULL DEFAULT 'general',
      contact_name TEXT NOT NULL,
      contact_email TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','in_progress','closed')),
      follow_up_note TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_vendor_inquiries_status ON vendor_inquiries(status, created_at DESC);
    CREATE TABLE IF NOT EXISTS resource_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
      saved_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('link','content','platform','other')),
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','working','resolved','declined')),
      reply TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reports_owner ON resource_reports(visitor_id,id);
    CREATE INDEX IF NOT EXISTS idx_reports_queue ON resource_reports(status,id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open ON resource_reports(visitor_id,resource_id) WHERE status IN ('pending','working');
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_usage(
      id INTEGER PRIMARY KEY, uid INTEGER NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL,
      device TEXT NOT NULL, ip TEXT NOT NULL, state TEXT NOT NULL, cost INTEGER NOT NULL,
      units INTEGER NOT NULL, tokens INTEGER DEFAULT 0, topic TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_period ON ai_usage(day,uid);
    CREATE INDEX IF NOT EXISTS ai_rate ON ai_usage(at);
    CREATE TABLE IF NOT EXISTS ai_turns(
      id INTEGER PRIMARY KEY, uid INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      thread TEXT NOT NULL, at INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, ids TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_threads ON ai_turns(uid,thread,at);
    CREATE TABLE IF NOT EXISTS ai_settings(id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_events(id INTEGER PRIMARY KEY, at INTEGER, actor TEXT, uid INTEGER, change TEXT);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS visitor_auth_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('github', 'email')),
      provider_uid TEXT NOT NULL,
      display_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(provider, provider_uid),
      UNIQUE(visitor_id, provider)
    );
    CREATE INDEX IF NOT EXISTS idx_visitor_auth_visitor ON visitor_auth_accounts(visitor_id);
    CREATE TABLE IF NOT EXISTS visitor_email_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('login', 'bind')),
      visitor_id INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON visitor_email_codes(email_hash, purpose, expires_at);
  `);
  migrateAdminColumns();
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL DEFAULT 'lobby',
      sender_id INTEGER,
      sender_username TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      sender_role TEXT NOT NULL DEFAULT 'admin',
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_admin_messages_channel ON admin_messages(channel, id);
  `);
  migrateAdminChatColumns();
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  seedDefaults();
  return db;
}

function seedDefaults() {
  const now = new Date().toISOString();
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(key, value);
  // B1-R4：只把仍是旧默认值的站点描述升级成五平台文案，管理员自定义过的文案保持不动。
  db.prepare("UPDATE settings SET value = ? WHERE key = 'description' AND value = ?").run(
    DEFAULT_SETTINGS.description,
    LEGACY_SITE_DESCRIPTION
  );
  const count = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n;
  if (count === 0) {
    const insertCategory = db.prepare(
      'INSERT INTO categories (name, slug, sort_order, created_at) VALUES (?, ?, ?, ?)'
    );
    for (const c of DEFAULT_CATEGORIES) insertCategory.run(c.name, c.slug, c.sortOrder, now);
  }
}

function closeDb() {
  if (db) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
  db = null;
  currentDbPath = null;
}

function handle() {
  if (!db) initDb();
  return db;
}

const q = {
  get(sql, ...params) {
    return handle().prepare(sql).get(...params);
  },
  all(sql, ...params) {
    return handle().prepare(sql).all(...params);
  },
  run(sql, ...params) {
    return handle().prepare(sql).run(...params);
  },
  exec(sql) {
    return handle().exec(sql);
  },
};

let txDepth = 0;

function transaction(fn) {
  const h = handle();
  const outer = txDepth === 0;
  txDepth += 1;
  const savepoint = `sp_${txDepth}`;
  let savepointOnly = !outer;
  if (outer) {
    try {
      h.exec('BEGIN IMMEDIATE');
    } catch (err) {
      if (!/within a transaction/i.test(String(err && err.message))) throw err;
      savepointOnly = true;
    }
  }
  if (savepointOnly) h.exec(`SAVEPOINT ${savepoint}`);
  try {
    const result = fn();
    h.exec(savepointOnly ? `RELEASE ${savepoint}` : 'COMMIT');
    txDepth -= 1;
    return result;
  } catch (err) {
    try {
      h.exec(savepointOnly ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    txDepth -= 1;
    throw err;
  }
}

function getSettings() {
  const rows = q.all('SELECT key, value FROM settings');
  const out = { ...DEFAULT_SETTINGS };
  for (const row of rows) out[row.key] = row.value;
  return out;
}

function getSecret(key) {
  const row = q.get('SELECT value FROM internal_secrets WHERE key = ?', key);
  return row && row.value ? row.value : null;
}

function setSecret(key, value) {
  const now = new Date().toISOString();
  q.run(
    'INSERT INTO internal_secrets (key, value, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    key,
    value,
    now,
    now
  );
  return value;
}

function setSettings(patch) {
  const stmt = handle().prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  for (const [key, value] of Object.entries(patch)) stmt.run(key, value);
  return getSettings();
}

module.exports = {
  initDb,
  closeDb,
  handle,
  transaction,
  q,
  getSettings,
  setSettings,
  getSecret,
  setSecret,
  DEFAULT_SETTINGS,
  DEFAULT_CATEGORIES,
};
