/**
 * macOS 适配：运行平台判断。
 *
 * 依据是 `navigator.userAgent`，不是 `isTauri()`：在 Mac 的浏览器里直接打开页面时，
 * 快捷键提示也应显示 ⌘。WKWebView 与桌面浏览器在 macOS 上的 UA 都含 `Macintosh`。
 */
export function isMacOS(): boolean {
  return navigator.userAgent.includes('Macintosh');
}
