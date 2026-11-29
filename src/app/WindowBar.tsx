import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, PanelLeftOpen, Square, X } from 'lucide-react';
import { isMacOS } from '../services/desktop/platform';

interface WindowBarProps {
  /** 侧栏是否展开；关闭时在窗口条左侧显示展开按钮。 */
  sidebarOpen?: boolean;
  onOpenSidebar?: () => void;
}

/**
 * The window's own title bar.
 *
 * The native one is switched off in Rust (`decorations(false)`), so this strip supplies what it
 * used to: a place to drag the window from, and minimise / maximise / close. Dragging is done by
 * `data-tauri-drag-region` rather than by listening for pointer events, which is what also keeps
 * double-click-to-maximise and the Windows snap gestures working.
 *
 * macOS 适配：macOS 上 Rust 端改为系统原生 Overlay 标题栏，红黄绿由系统绘制。页面只保留
 * 一条拖动条，并在左侧留出红绿灯的位置；进入系统全屏时红绿灯隐藏，拖动条随之收起。
 * 侧栏关闭时，展开按钮放在这条拖动条里，而不是浮在内容区上方，避免与标题栏重叠。
 *
 * It is rendered only in the desktop shell; a browser has no window to control.
 */
export function WindowBar({ sidebarOpen = true, onOpenSidebar }: WindowBarProps = {}) {
  const macos = isMacOS();
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    // Windows 分支：自绘的最大化按钮要跟随窗口状态。
    if (macos) return;
    const appWindow = getCurrentWindow();
    let mounted = true;
    const sync = (): void => {
      void appWindow.isMaximized().then((value) => {
        if (mounted) setMaximized(value);
      });
    };
    sync();
    // Maximising by any route (button, double click, snap layout) has to update the icon.
    const pending = appWindow.onResized(sync);
    return () => {
      mounted = false;
      void pending.then((unlisten) => {
        unlisten();
      });
    };
  }, [macos]);

  useEffect(() => {
    // macOS 适配：系统全屏时红绿灯自动隐藏，拖动条也收起，避免留下 34px 空白。
    if (!macos) return;
    const appWindow = getCurrentWindow();
    let mounted = true;
    const sync = (): void => {
      void appWindow.isFullscreen().then((value) => {
        if (mounted) setFullscreen(value);
      });
    };
    sync();
    const pending = appWindow.onResized(sync);
    return () => {
      mounted = false;
      void pending.then((unlisten) => {
        unlisten();
      });
    };
  }, [macos]);

  const toggleLabel = maximized ? '向下还原' : '最大化';

  const expandButton =
    sidebarOpen || onOpenSidebar === undefined ? null : (
      <button
        type="button"
        className="window-bar__expand"
        aria-label="展开侧栏"
        title="展开侧栏"
        onClick={onOpenSidebar}
      >
        <PanelLeftOpen size={14} aria-hidden="true" />
      </button>
    );

  if (macos) {
    return (
      <div
        className="window-bar"
        data-tauri-drag-region="true"
        data-fullscreen={fullscreen ? 'true' : 'false'}
      >
        {expandButton}
      </div>
    );
  }

  return (
    <div className="window-bar" data-tauri-drag-region="true">
      {expandButton}
      <div className="window-bar__buttons">
        <button
          type="button"
          className="window-bar__btn"
          aria-label="最小化"
          title="最小化"
          onClick={() => {
            void getCurrentWindow().minimize();
          }}
        >
          <Minus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="window-bar__btn"
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => {
            void getCurrentWindow().toggleMaximize();
          }}
        >
          {maximized ? (
            <Copy size={12} aria-hidden="true" />
          ) : (
            <Square size={11} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="window-bar__btn window-bar__btn--close"
          aria-label="关闭窗口"
          title="关闭窗口"
          onClick={() => {
            void getCurrentWindow().close();
          }}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
