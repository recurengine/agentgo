-- 会话：一次可继续对话的 Agent 工作单元及其当前配置。
CREATE TABLE IF NOT EXISTS session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 会话在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  updated_at INTEGER NOT NULL,                       -- 最近一次状态或配置变更时间（Unix 毫秒）。
  agent_id TEXT NOT NULL,                            -- 当前使用的 Agent 稳定标识。
  status TEXT NOT NULL CHECK (status IN ('completed', 'running', 'pending', 'ended')), -- 会话状态。
  last_user_message_at INTEGER NOT NULL,             -- 最近一条被接受的用户消息时间（Unix 毫秒）。
  ended_at INTEGER,                                  -- 结束时间（Unix 毫秒）；未结束时为空。
  desired_model_provider TEXT,                       -- 期望模型的供应商稳定键。
  desired_model_id TEXT,                             -- 期望的模型标识。
  desired_effort TEXT,                               -- 期望的思考强度。
  desired_mode TEXT,                                 -- 期望的执行模式。
  desired_source TEXT,                               -- 最近一次模型或模式设置的来源。
  desired_at INTEGER,                                -- 最近一次模型或模式设置时间（Unix 毫秒）。
  credential_ref TEXT,                               -- 凭据库中的引用键，不是实体 ID。
  project_id INTEGER,                                -- 绑定的项目行标识；普通会话为空。
  project_path TEXT,                                 -- 会话工作区路径。
  git_base_branch TEXT,                              -- 创建时的 Git 基线分支。
  git_base_oid TEXT,                                 -- 创建时的 Git 基线提交。
  title TEXT NOT NULL DEFAULT ''                     -- 用户可见标题；为空时客户端回退到会话标识。
);

CREATE INDEX IF NOT EXISTS session_updated ON session(updated_at, id);
CREATE INDEX IF NOT EXISTS session_project_path ON session(project_path);

-- 会话墓碑：记录已删除会话的本机标识，防止客户端把迟到的引用当成新会话。
CREATE TABLE IF NOT EXISTS session_tombstone (
  session_id INTEGER PRIMARY KEY,                    -- 被删除会话的数字标识；不随会话删除而消失。
  deleted_at INTEGER NOT NULL                        -- 删除时间（Unix 毫秒）。
);

CREATE INDEX IF NOT EXISTS session_tombstone_changed
  ON session_tombstone(deleted_at, session_id);

-- 轮次：会话内一次用户输入触发的代理执行。
CREATE TABLE IF NOT EXISTS turn (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 轮次在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  session_id INTEGER NOT NULL REFERENCES session(id), -- 所属会话的数字标识。
  agent_id TEXT NOT NULL,                            -- 执行该轮次的 Agent 稳定标识。
  client_turn_id TEXT NOT NULL,                      -- 客户端提供的幂等键，不是行标识。
  status TEXT NOT NULL,                              -- 轮次状态。
  ended_at INTEGER,                                  -- 结束时间（Unix 毫秒）；未结束时为空。
  error_json TEXT,                                   -- 失败详情 JSON。
  usage_json TEXT,                                   -- 用量汇总 JSON。
  snapshot_json TEXT,                                -- 轮次启动时的模型与配置快照 JSON。
  UNIQUE(session_id, client_turn_id)
);

CREATE INDEX IF NOT EXISTS turn_created_at ON turn(created_at);

-- 用量：一次模型请求记录的 token 用量。
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 用量记录在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 记录时间（Unix 毫秒）。
  session_id INTEGER NOT NULL REFERENCES session(id), -- 所属会话的数字标识。
  turn_id INTEGER NOT NULL,                          -- 所属轮次的数字标识。
  agent_id TEXT NOT NULL,                            -- 使用的 Agent 稳定标识。
  provider_id TEXT NOT NULL,                         -- 供应商稳定键，不是供应商表的行 ID。
  model_id TEXT NOT NULL,                            -- 模型标识。
  input_tokens INTEGER NOT NULL DEFAULT 0,           -- 输入 token 数。
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,    -- 命中缓存的输入 token 数。
  output_tokens INTEGER NOT NULL DEFAULT 0,          -- 输出 token 数。
  request_count INTEGER NOT NULL DEFAULT 1           -- 计入本次请求的次数。
);

CREATE INDEX IF NOT EXISTS usage_created ON usage(created_at);

CREATE INDEX IF NOT EXISTS usage_dimensions
  ON usage(agent_id, provider_id, model_id, created_at);

CREATE INDEX IF NOT EXISTS usage_session_turn ON usage(session_id, turn_id);

-- 事件：会话内按序追加的 durable 事件，seq 同时是订阅和分页游标。
CREATE TABLE IF NOT EXISTS event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,             -- 事件在本机的递增标识，也是读取游标。
  created_at INTEGER NOT NULL,                       -- 写入时间（Unix 毫秒）。
  session_id INTEGER NOT NULL,                       -- 所属会话的数字标识。
  row_kind TEXT NOT NULL CHECK (row_kind IN ('line', 'daemon')), -- 事件来源类别。
  type TEXT NOT NULL,                                -- 事件类型。
  turn_id INTEGER,                                   -- 所属轮次的数字标识；会话级事件为空。
  uuid TEXT,                                         -- 原生事件的稳定 UUID，不是行标识。
  parent_uuid TEXT,                                  -- 原生父事件 UUID。
  timestamp TEXT,                                    -- 原生事件记录的时间文本。
  native_session_id TEXT NOT NULL DEFAULT '',        -- Agent 原生会话标识，不是本地会话 ID。
  subpath TEXT NOT NULL DEFAULT '',                  -- 原生会话内的子路径。
  is_sidechain INTEGER NOT NULL DEFAULT 0,           -- 是否属于侧链事件。
  provider TEXT NOT NULL DEFAULT '',                 -- 原生事件来源供应商键。
  payload_json TEXT NOT NULL                         -- 事件负载 JSON。
);

CREATE INDEX IF NOT EXISTS event_session_seq ON event(session_id, seq);

CREATE INDEX IF NOT EXISTS event_session_native_seq
  ON event(session_id, native_session_id, subpath, seq);

CREATE INDEX IF NOT EXISTS event_daemon_type_session_seq
  ON event(type, session_id, seq)
  WHERE row_kind = 'daemon';

CREATE UNIQUE INDEX IF NOT EXISTS event_line_uuid
  ON event(session_id, native_session_id, subpath, uuid)
  WHERE row_kind = 'line' AND uuid IS NOT NULL;

-- 原生上下文：会话在每个 Agent 与路由组合下接管原生上下文的账本。
CREATE TABLE IF NOT EXISTS native_context (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 账本行在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  updated_at INTEGER NOT NULL,                       -- 最近更新时间（Unix 毫秒）。
  session_id INTEGER NOT NULL REFERENCES session(id), -- 所属会话的数字标识。
  agent_id TEXT NOT NULL,                            -- 原生会话所属 Agent 的稳定标识。
  route TEXT NOT NULL CHECK (route IN ('native', 'gateway')), -- 上下文写入路由。
  kind TEXT NOT NULL DEFAULT '',                     -- 上下文类型。
  native_session_id TEXT,                            -- Agent 原生会话标识，不是本地会话 ID。
  source_native_session_id TEXT,                     -- 上下文来源的原生会话标识。
  agent_version TEXT NOT NULL DEFAULT '',            -- 产生该上下文的 Agent 版本。
  storage_root TEXT NOT NULL DEFAULT '',             -- 原生存储根目录。
  workspace_path TEXT NOT NULL DEFAULT '',           -- 原生工作区路径。
  state TEXT NOT NULL CHECK (state IN ('empty', 'seeding', 'ready', 'dirty', 'stale', 'unsupported', 'failed')), -- 账本状态。
  covered_through_seq INTEGER NOT NULL DEFAULT 0,    -- 已确认接入的事件游标。
  last_error TEXT,                                   -- 最近一次失败原因。
  UNIQUE(session_id, agent_id, route)
);

CREATE INDEX IF NOT EXISTS native_context_session
  ON native_context(session_id, updated_at);

CREATE UNIQUE INDEX IF NOT EXISTS native_context_native_session
  ON native_context(agent_id, route, native_session_id)
  WHERE native_session_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS native_context_source_session
  ON native_context(agent_id, route, source_native_session_id)
  WHERE source_native_session_id IS NOT NULL;

-- 原生迁移：把一段事件区间交给另一个 Agent 或路由的传输记录。
CREATE TABLE IF NOT EXISTS native_transfer (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 迁移记录在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  completed_at INTEGER,                              -- 完成时间（Unix 毫秒）；未完成时为空。
  session_id INTEGER NOT NULL REFERENCES session(id), -- 所属会话的数字标识。
  agent_id TEXT NOT NULL,                            -- 接收方的 Agent 稳定标识。
  route TEXT NOT NULL,                               -- 接收方的上下文路由。
  source_agent_id TEXT NOT NULL DEFAULT '',          -- 发送方的 Agent 稳定标识。
  mode TEXT NOT NULL CHECK (mode IN ('full', 'delta', 'fallback')), -- 传输模式。
  strategy TEXT NOT NULL DEFAULT '',                 -- 选定的迁移策略。
  from_seq INTEGER NOT NULL,                         -- 起始事件游标（含）。
  to_seq INTEGER NOT NULL,                           -- 结束事件游标（含）。
  status TEXT NOT NULL CHECK (status IN ('pending', 'transferring', 'injected', 'committed', 'failed')), -- 传输状态。
  marker TEXT NOT NULL DEFAULT '',                   -- 注入内容使用的边界标记。
  seed_uuids_json TEXT NOT NULL DEFAULT '[]',        -- 已注入事件的 UUID 列表 JSON。
  error_json TEXT                                    -- 失败详情 JSON。
);

CREATE INDEX IF NOT EXISTS native_transfer_session
  ON native_transfer(session_id, created_at);

-- 原生转录游标：每个会话在原生日志文件中的读取位置。
CREATE TABLE IF NOT EXISTS native_transcript_cursor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 游标行在本机的数字标识。
  updated_at INTEGER NOT NULL,                       -- 最近推进时间（Unix 毫秒）。
  session_id INTEGER NOT NULL REFERENCES session(id), -- 所属会话的数字标识。
  agent_id TEXT NOT NULL,                            -- 读取的 Agent 稳定标识。
  route TEXT NOT NULL,                               -- 读取的上下文路由。
  path TEXT NOT NULL,                                -- 原生转录文件路径。
  offset INTEGER NOT NULL DEFAULT 0,                 -- 已读字节偏移。
  size INTEGER NOT NULL DEFAULT 0,                   -- 已观察到的文件大小（字节）。
  UNIQUE(session_id, agent_id, route, path)
);

-- 权限请求：Agent 请求用户批准一次受控操作。
CREATE TABLE IF NOT EXISTS permission (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 权限请求在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  resolved_at INTEGER,                               -- 用户响应时间（Unix 毫秒）；未响应时为空。
  session_id INTEGER NOT NULL,                       -- 所属会话的数字标识。
  turn_id INTEGER NOT NULL,                          -- 所属轮次的数字标识。
  status TEXT NOT NULL,                              -- 权限请求状态。
  request_json TEXT NOT NULL,                        -- 展示给用户的请求内容 JSON。
  resolution_json TEXT                               -- 用户响应内容 JSON。
);

-- 设置：Daemon 级配置的键值存储。
CREATE TABLE IF NOT EXISTS setting (
  key TEXT PRIMARY KEY,                              -- 设置项稳定键，不是行标识。
  value_json TEXT NOT NULL                           -- 设置值 JSON。
);

-- 供应商：用户添加的模型供应商配置；provider_key 是对外稳定标识。
CREATE TABLE IF NOT EXISTS provider (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 供应商配置行在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  updated_at INTEGER NOT NULL,                       -- 最近更新时间（Unix 毫秒）。
  provider_key TEXT NOT NULL UNIQUE,                 -- 供应商稳定键；模型、凭据和协议引用此键。
  name TEXT NOT NULL,                                -- 用户可见名称。
  config_json TEXT NOT NULL                          -- 供应商配置 JSON。
);

-- 模型请求：按会话和客户端请求键缓存的幂等模型响应。
CREATE TABLE IF NOT EXISTS model_request (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 缓存行在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  session_id INTEGER NOT NULL,                       -- 所属会话的数字标识。
  client_request_id TEXT NOT NULL,                   -- 客户端提供的幂等键，不是行标识。
  response_json TEXT NOT NULL,                       -- 缓存的响应 JSON。
  UNIQUE(session_id, client_request_id)
);

-- 项目：绑定到会话工作区的本机项目。
CREATE TABLE IF NOT EXISTS project (
  id INTEGER PRIMARY KEY AUTOINCREMENT,              -- 项目在本机的数字标识。
  created_at INTEGER NOT NULL,                       -- 创建时间（Unix 毫秒）。
  updated_at INTEGER NOT NULL,                       -- 最近更新时间（Unix 毫秒）。
  name TEXT NOT NULL,                                -- 项目名称。
  path TEXT NOT NULL UNIQUE,                         -- 项目目录的绝对路径。
  last_selected_at INTEGER                           -- 用户最近在新建会话中选择该项目的时间（Unix 毫秒）；从未选择为 NULL。
);

-- 项目会话偏好：项目默认值与上次显式选择，按字段独立覆盖。
CREATE TABLE IF NOT EXISTS project_session_preference (
  project_id INTEGER NOT NULL,                       -- 所属项目在本机的数字标识。
  updated_at INTEGER NOT NULL,                       -- 最近修改时间（Unix 毫秒）。
  scope TEXT NOT NULL CHECK (scope IN ('default', 'last')), -- default 为项目配置，last 为上次用户选择。
  field TEXT NOT NULL CHECK (field IN ('agent', 'mode', 'provider', 'model', 'effort', 'syncWorktree')), -- 独立设置的字段。
  value_json TEXT NOT NULL,                          -- 字段值 JSON；模型保存供应商与模型标识。
  PRIMARY KEY (project_id, scope, field)
);

-- 快捷建议：每个会话当前的一条下一步输入建议；独立于 durable 事件。
CREATE TABLE IF NOT EXISTS prompt_suggestion (
  session_id INTEGER PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE, -- 所属会话的数字标识。
  created_at INTEGER NOT NULL,                       -- 记录时间（Unix 毫秒）。
  turn_id INTEGER NOT NULL,                          -- 建议对应的轮次数字标识。
  suggestion TEXT NOT NULL                           -- 规范化为单行的建议文本。
);
