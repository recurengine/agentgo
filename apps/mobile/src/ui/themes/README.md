# 移动端主题

`default.ts` 是移动端唯一的主题来源：

- `ThemeColors`：样式表消费的语义色契约。
- `lightColors` / `darkColors`：默认浅色、深色调色板，所有值都取自
  `@agentgo/design-tokens`，不要在组件或样式表里另写颜色常量。

`../styles.ts` 用两套调色板分别生成浅色、深色 StyleSheet；`../theme.tsx` 按系统配色选择并下发。
状态色、交互色、媒体底色都通过语义字段读取，例如 `colors.accent`、`colors.warn`、`colors.mediaStage`。

## 自定义主题

只调整默认主题时，直接修改 `default.ts` 的颜色值即可；`../styles.ts` 会在模块加载时用新调色板重建 StyleSheet。

需要并行提供多个主题时：

1. 复制 `default.ts` 为同目录下的新文件（例如 `ocean.ts`），保持导出结构不变，只替换颜色值。
2. 在 `../styles.ts` 用新调色板生成 StyleSheet，并在 `../theme.tsx` 中按主题选择。
3. 新增语义色时，先加到 `packages/design-tokens`，再同步扩充 `ThemeColors`，避免各处硬编码。

主题只负责颜色；字号、间距等排版节奏由 `../styles.ts` 统一维护。
