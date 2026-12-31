-- 服务端 MySQL 初始表结构（迁移基线，已冻结，不可再修改）。
--
-- 规则：
--   - 所有语句必须幂等：只使用 CREATE TABLE IF NOT EXISTS。
--   - 不使用 ALTER / DROP / TRUNCATE / INSERT / USE。
--   - 每张表和每个字段都必须带 COMMENT。
--   - created_at / updated_at 紧跟主键字段；无 id 的表放在复合主键之后。
--   - 表不指定字符集/排序规则，统一继承数据库默认（utf8mb4 / utf8mb4_bin）。
--   - 时间点统一使用 BIGINT NOT NULL（Unix 毫秒时间戳）；“未发生”的事件存 0，日期仍用 DATE。
--   - 新增表或调整列、索引时新增迁移文件，不修改本文件。

CREATE TABLE IF NOT EXISTS `user` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '用户 ID',
  `created_at` BIGINT NOT NULL COMMENT '创建时间（Unix 毫秒时间戳）',
  `name` VARCHAR(200) NULL COMMENT '显示名称（可空）',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='用户';

CREATE TABLE IF NOT EXISTS `user_identity` (
  `provider` TINYINT UNSIGNED NOT NULL COMMENT '登录提供方枚举值：1=github',
  `provider_user_id` VARCHAR(64) NOT NULL COMMENT '提供方用户 ID',
  `created_at` BIGINT NOT NULL COMMENT '绑定时间（Unix 毫秒时间戳）',
  `user_id` BIGINT UNSIGNED NOT NULL COMMENT '用户 ID',
  `provider_login` VARCHAR(200) NULL COMMENT '提供方登录名',
  `provider_email` VARCHAR(320) NULL COMMENT '提供方已验证邮箱；未验证不写入；允许相同邮箱出现在多个身份',
  PRIMARY KEY (`provider`, `provider_user_id`),
  KEY `idx_user_identity_provider_email` (`provider_email`),
  KEY `idx_user_identity_user_id` (`user_id`)
) ENGINE=InnoDB COMMENT='用户第三方身份绑定';

CREATE TABLE IF NOT EXISTS `login_session` (
  `session_hash` VARCHAR(64) NOT NULL COMMENT '登录会话摘要（主键）',
  `created_at` BIGINT NOT NULL COMMENT '创建时间（Unix 毫秒时间戳）',
  `provider` TINYINT UNSIGNED NOT NULL COMMENT '登录提供方枚举值：1=github',
  `device_code` VARCHAR(255) NOT NULL COMMENT '提供方设备码（仅服务端使用）',
  `interval_seconds` INT NOT NULL COMMENT '轮询间隔（秒）',
  `last_polled_at` BIGINT NOT NULL COMMENT '上次轮询上游时间（Unix 毫秒时间戳；0=未发生）',
  `expires_at` BIGINT NOT NULL COMMENT '过期时间（Unix 毫秒时间戳）',
  `used_at` BIGINT NOT NULL COMMENT '完成/消费时间（Unix 毫秒时间戳；0=未发生）',
  PRIMARY KEY (`session_hash`),
  KEY `idx_login_session_expires_at` (`expires_at`)
) ENGINE=InnoDB COMMENT='第三方登录会话';

CREATE TABLE IF NOT EXISTS `access_token` (
  `token_hash` VARCHAR(64) NOT NULL COMMENT 'refresh token 的 SHA-256 摘要（主键）',
  `created_at` BIGINT NOT NULL COMMENT '创建时间（Unix 毫秒时间戳）',
  `updated_at` BIGINT NOT NULL COMMENT '更新时间（Unix 毫秒时间戳）',
  `session_id` VARCHAR(64) NOT NULL COMMENT '会话 ID（JWT sid）',
  `user_id` BIGINT UNSIGNED NOT NULL COMMENT '所属用户 ID',
  `kind` VARCHAR(20) NOT NULL COMMENT '会话类型：daemon/mobile',
  `expires_at` BIGINT NOT NULL COMMENT 'refresh token 过期时间（Unix 毫秒时间戳）',
  `used_at` BIGINT NOT NULL COMMENT '轮换使用时间（Unix 毫秒时间戳；0=未发生）',
  `replaced_by_hash` VARCHAR(64) NULL COMMENT '轮换后的后继 refresh token 摘要',
  `revoked_at` BIGINT NOT NULL COMMENT '撤销时间（Unix 毫秒时间戳；0=未发生）',
  `revoked_reason` VARCHAR(64) NULL COMMENT '撤销原因',
  PRIMARY KEY (`token_hash`),
  KEY `idx_access_token_session_id_used_at` (`session_id`, `used_at`),
  KEY `idx_access_token_user_id` (`user_id`),
  KEY `idx_access_token_expires_at` (`expires_at`)
) ENGINE=InnoDB COMMENT='用户会话与 refresh token';

CREATE TABLE IF NOT EXISTS `computer` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '电脑 ID',
  `created_at` BIGINT NOT NULL COMMENT '创建时间（Unix 毫秒时间戳）',
  `updated_at` BIGINT NOT NULL COMMENT '更新时间（Unix 毫秒时间戳）',
  `device_id` VARCHAR(128) NOT NULL COMMENT '电脑安装级设备标识（客户端生成）',
  `owner_user_id` BIGINT UNSIGNED NOT NULL COMMENT '所有者用户 ID',
  `name` VARCHAR(200) NOT NULL COMMENT '电脑名称',
  `online` BOOLEAN NULL COMMENT '是否在线',
  `last_seen_at` BIGINT NOT NULL COMMENT '最后在线时间（Unix 毫秒时间戳；0=未发生）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_computer_device_id` (`device_id`),
  KEY `idx_computer_owner_user_id` (`owner_user_id`)
) ENGINE=InnoDB COMMENT='移动配对的电脑';

CREATE TABLE IF NOT EXISTS `mobile_pairing` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '配对 ID',
  `created_at` BIGINT NOT NULL COMMENT '创建时间（Unix 毫秒时间戳）',
  `updated_at` BIGINT NOT NULL COMMENT '更新时间（Unix 毫秒时间戳）',
  `computer_id` BIGINT UNSIGNED NOT NULL COMMENT '电脑 ID',
  `user_id` BIGINT UNSIGNED NOT NULL COMMENT '用户 ID',
  `device_id` VARCHAR(128) NOT NULL COMMENT '移动设备 ID',
  `device_name` VARCHAR(200) NULL COMMENT '设备名称',
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_mobile_pairing` (`computer_id`, `user_id`, `device_id`)
) ENGINE=InnoDB COMMENT='电脑与移动设备配对关系';

CREATE TABLE IF NOT EXISTS `mobile_login_credential` (
  `credential_hash` VARCHAR(64) NOT NULL COMMENT '凭证摘要（主键）',
  `created_at` BIGINT NOT NULL COMMENT '创建时间（Unix 毫秒时间戳）',
  `user_id` BIGINT UNSIGNED NOT NULL COMMENT '所属用户 ID',
  `computer_id` BIGINT UNSIGNED NOT NULL COMMENT '目标电脑 ID（每台电脑唯一一条）',
  `expires_at` BIGINT NOT NULL COMMENT '过期时间（Unix 毫秒时间戳；永久凭证为 0）',
  `used_at` BIGINT NOT NULL COMMENT '使用时间（Unix 毫秒时间戳；0=未发生，永久凭证始终为 0）',
  `permanent` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否永久凭证：0=一次性，1=永久',
  PRIMARY KEY (`credential_hash`),
  UNIQUE KEY `uq_mobile_login_credential_computer` (`computer_id`),
  KEY `idx_mobile_login_credential_user_id` (`user_id`)
) ENGINE=InnoDB COMMENT='移动登录凭证';
