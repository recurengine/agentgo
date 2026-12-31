# AgentGo desktop themes

`default.css` is the only place that defines desktop theme values: colors,
the type scale and list rhythm. Layout rules in `../styles.css` consume
variables such as `--bg`, `--accent`, `--font-size-row` and `--row-height`;
they should not introduce new colors or one-off type-scale values.

## Adding a custom theme

1. Copy `default.css` to a new file, for example `ocean.css`.
2. Override the variables you need. Keep the variable names unchanged.
3. Import the new theme instead of (or after) `default.css` from `styles.css`
   or load it at runtime.
4. Keep the light block under `:root` and the dark override under
   `html[data-theme="dark"]` so the existing theme switcher keeps working.

If a custom theme needs a different default light/dark palette, it can replace
the two blocks wholesale. The test in `default.test.tsx` only guards the
default theme against drift from `@agentgo/design-tokens`; custom themes are
free to define their own values.
