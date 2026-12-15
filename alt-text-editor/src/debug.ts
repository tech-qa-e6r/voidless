// Dev-only debug logger. No-ops in production builds, so the [layout]/[pane]/
// [drag]/[pending]/[focus]/… traces don't spam the console for end users.
// For real diagnostics that should survive in production, use console.error /
// console.warn directly.
export const dlog: (...args: unknown[]) => void =
  import.meta.env.DEV ? console.log.bind(console) : () => {};
