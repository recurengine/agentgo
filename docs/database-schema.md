# 数据库表结构变更

Daemon 使用 SQLite，服务端使用 MySQL，各自保留迁移执行器；两边统一目录、命名和编写规则。

## 目录与命名

表结构 SQL 直接放在各应用的 `schema/` 目录，随应用一起打包：

```text
apps/daemon/schema/0001_init.sql
apps/server/schema/0001_init.sql
```

- 文件名是 `NNNN_描述.sql`：四位补零编号，描述用小写字母、数字和下划线，例如 `0002_add_user_email.sql`。
- 编号从 1 连续递增，加载器按编号排序，不靠清单决定顺序。编号断档、文件名不合规或第一份不是 `0001_init.sql` 时，应用拒绝启动。
- 编号是迁移的身份，数据库的 `_migration` 表按编号记录已执行的版本。
- `0001_init.sql` 是完整的初始结构，也是之后变化的起点；发布后冻结。不另外维护一份“当前完整 schema”。
- 目录中的文件只承载完整、不可变的升级 SQL，不放查询 SQL、种子数据、调试脚本或降级脚本。服务端同目录的 Go 文件只负责嵌入、解析和校验。

## 编写规则

- 已发布的迁移不修改内容、不改名、不重排；新的变化只追加下一个编号的文件。加载器会自动发现文件，不需要注册清单。
- 一份迁移只做一件逻辑上的事。新增列、回填数据、建立索引应拆开，使每一步都能单独判断和执行。除初始文件外，服务端迁移只含一条 SQL；Daemon 的 SQLite 迁移在事务内执行，可以包含多条，但同样按一件事拆分。
- Daemon 和默认配置的服务端在启动时自动执行尚未应用的迁移；迁移只向前，不提供回滚脚本。
- 结构变化必须兼容仍可能运行的旧版本：先加可空或有默认值的列、新表和新索引，回填单独且可重复执行；删除、改名、收紧约束留到后续不再有代码依赖的版本。
- 数据回填放在独立的迁移里并保证可重复执行，不能要求用户删除数据库重建。

## 执行差异

| | Daemon（SQLite） | 服务端（MySQL） |
|---|---|---|
| 事务 | 每份迁移在事务中执行，失败回滚 | DDL 隐式提交，不能回滚 |
| 记录 | 编号和完成时间 | 编号、文件名、摘要、执行中/已完成、完成时间 |
| 保护 | 按编号跳过已应用版本 | 校验已应用文件的摘要；咨询锁避免并发启动重复执行；执行前记为 `running` |
| 失败 | 事务回滚，版本未记录 | 保留 `running` 记录并阻止启动，确认数据库状态后再处理 |

服务端第一次接管没有 `_migration` 记录的已有数据库时，会核验基线要求的表、列和索引；缺少结构说明该库早于基线，需要显式迁移，不会自动补列。Daemon 一直有迁移记录，不涉及接管。

## 服务端手动执行

服务端默认在启动时自动执行迁移（`AGENTGO_SERVER_DB_AUTO_MIGRATE=true`，公开仓库默认配置为 `true`）。设置为 `false` 后，启动阶段不自动建库、不执行迁移 SQL，也不检查 `_migration` 状态，直接打开目标数据库并启动服务。目标数据库必须已存在，结构变更必须在升级服务端镜像前人工完成。

手动模式不提供迁移命令或回滚脚本，需要自行执行 SQL 并维护 `_migration` 记录；一致的记录便于审计，也能在以后重新开启自动迁移时通过摘要校验。首次接管已有库或手动初始化新库时，先创建记录表并记录基线：

```sql
CREATE TABLE IF NOT EXISTS `_migration` (
  `version` BIGINT UNSIGNED NOT NULL COMMENT '迁移版本号',
  `name` VARCHAR(255) NOT NULL COMMENT '迁移文件名',
  `checksum` CHAR(64) NOT NULL COMMENT '迁移文件 SHA-256 摘要',
  `status` VARCHAR(16) NOT NULL COMMENT '执行状态：running=执行中，applied=已完成',
  `applied_at` BIGINT NOT NULL DEFAULT 0 COMMENT '完成时间（Unix 毫秒时间戳；执行中为 0）',
  PRIMARY KEY (`version`)
) ENGINE=InnoDB COMMENT='服务端数据库迁移记录';
```

基线 `0001_init.sql` 是幂等建表语句，可先人工执行再记录。摘要取迁移文件原始字节的 SHA-256 小写十六进制：

```bash
shasum -a 256 apps/server/schema/0001_init.sql   # macOS；Linux 使用 sha256sum
```

```sql
INSERT INTO `_migration` (`version`, `name`, `checksum`, `status`, `applied_at`)
VALUES (1, '0001_init.sql', '<SHA-256>', 'applied',
        CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS SIGNED));
```

以后每个新文件按编号依次人工执行 SQL，成功后再写入同样格式的记录（`version` 为文件名前四位数字，`name` 为完整文件名，摘要重新计算）：

```sql
INSERT INTO `_migration` (`version`, `name`, `checksum`, `status`, `applied_at`)
VALUES (2, '0002_example.sql', '<SHA-256>', 'applied',
        CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS SIGNED));
```

MySQL DDL 不能回滚。执行失败时先确认数据库实际状态并完成剩余变更，再把记录写为 `applied`。手动模式的启动不检查迁移状态，遗漏迁移可能让新代码连接旧表结构，必须在升级镜像前完成 SQL 和记录。

## 增加一次变更

1. 在对应应用的 `schema/` 中新增下一个编号的 SQL 文件。
2. 服务端除初始文件外只写一条 SQL；Daemon 需要多条时放在同一份迁移中，与单个逻辑变化一起提交或回滚。
3. 同步修改读写该结构的代码和测试，按“先扩展、后收缩”的顺序分版本发布。
4. 不修改迁移加载器中的文件清单；自动模式启动时按编号自动发现和执行。关闭自动迁移的服务端在升级前按上文手动步骤执行 SQL 并更新 `_migration`。
