/**
 * macOS 适配：运行平台判断。
 *
 * 依据是 `navigator.userAgent`，不是 `isTauri()`：在 Mac 的浏览器里直接打开页面时，
 * 快捷键提示也应显示 ⌘。WKWebView 与桌面浏览器在 macOS 上的 UA 都含 `Macintosh`。
 */
export function isMacOS(): boolean {
  return navigator.userAgent.includes('Macintosh');
}

/** macOS 显示 ⌘，其余平台显示 Ctrl。 */
export function modKeyLabel(): string {
  return isMacOS() ? '⌘' : 'Ctrl';
}

/** macOS 的 Option 键显示 ⌥，其余平台显示 Alt。 */
export function altKeyLabel(): string {
  return isMacOS() ? '⌥' : 'Alt';
}

/** 阅读位置快捷键：macOS 写作 ⌥←，其余平台保持 Alt+←。 */
export function altArrowLabel(arrow: '←' | '→'): string {
  return isMacOS() ? `${altKeyLabel()}${arrow}` : `${altKeyLabel()}+${arrow}`;
}
