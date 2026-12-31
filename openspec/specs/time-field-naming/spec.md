# time-field-naming

## Purpose

约束 AgentGo 自有持久化与对外契约中的时间字段命名。

## Requirements
### Requirement: 时间字段不带单位后缀

AgentGo 自己定义的 SQLite 列、协议字段、JSON 字段和配置字段只要表示时间量（时刻、时长、超时、间隔、窗口或偏移量），MUST 去掉名称末尾的 `_ms` 或 `Ms` 后缀。改写后的值 MUST 继续按毫秒计数，MUST NOT 改变数值语义或做单位换算。Agent/provider 原样透传的第三方负载 MUST 保留其原始字段名。

#### Scenario: 写入和读取时间字段

- **WHEN** Daemon 持久化或对外返回创建时间、剩余时长或超时配置
- **THEN** 字段名分别为 `createdAt`、`remaining`、`timeout` 等不带单位后缀的形式，值仍是原来的毫秒数

#### Scenario: 读取第三方原生负载

- **WHEN** Agent 原生事件或供应商响应把带单位后缀的字段原样交给客户端
- **THEN** 该负载保持供应商原始字段名，不被改写
