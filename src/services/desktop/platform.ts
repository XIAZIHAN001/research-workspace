import { isDesktopApp } from './aiService';

/**
 * macOS 适配：运行平台判断。
 *
 * 依据是 `navigator.userAgent`，不是 `isTauri()`：在 Mac 的浏览器里直接打开页面时，
 * 快捷键提示也应显示 ⌘。WKWebView 与桌面浏览器在 macOS 上的 UA 都含 `Macintosh`。
 */
export function isMacOS(): boolean {
  return navigator.userAgent.includes('Macintosh');
}

export function isWindows(): boolean {
  return navigator.userAgent.includes('Windows');
}

export function isMacDesktop(): boolean {
  return isDesktopApp() && isMacOS();
}

/** Tauri 处理整棵头部子树，并跳过其中的交互控件。 */
export function desktopDragRegion(): 'deep' | undefined {
  return isDesktopApp() ? 'deep' : undefined;
}

export function formatShortcut(
  key: string,
  { alt = false, macSpace = false }: { alt?: boolean; macSpace?: boolean } = {},
): string {
  if (isMacOS()) return `${alt ? '⌥' : '⌘'}${macSpace ? ' ' : ''}${key}`;
  return `${alt ? 'Alt' : 'Ctrl'}\u00a0+\u00a0${key}`;
}
