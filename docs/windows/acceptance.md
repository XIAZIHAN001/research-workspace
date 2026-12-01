# Windows 适配验收

代码基于主分支 `297192d`，在 `codex/windows-adaptation` 上实现 `windows-adaptation-plan.md` 中的适配项。

## 实现位置

| 项目                                             | 文件                                                                                                                                                                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 右上角窗口控件、44px 标题栏和状态反馈            | [WindowBar.tsx](../../src/app/WindowBar.tsx)、[windows.css](../../src/styles/windows.css)                                                                                           |
| 页面标题区拖动、窗口空白区双击、Windows 键位提示 | [platform.ts](../../src/services/desktop/platform.ts)、[ProfilePanel.tsx](../../src/features/settings/ProfilePanel.tsx)、[ReaderView.tsx](../../src/features/reader/ReaderView.tsx) |
| 原生 Acrylic、WebView2 透明背景和主题同步        | [main.rs](../../src-tauri/src/main.rs)、[App.tsx](../../src/app/App.tsx)                                                                                                            |
| 实色侧栏、10px 滚动条和悬浮层材质                | [windows.css](../../src/styles/windows.css)                                                                                                                                         |
| Windows NSIS 构建与产物上传                      | [windows-nsis.yml](../../.github/workflows/windows-nsis.yml)                                                                                                                        |

## 本机验证

- `npm run check` 通过，覆盖前端和服务端的 106 个文件、1859 个测试。
- `npm run build` 与 macOS `cargo check --manifest-path src-tauri/Cargo.toml --locked --offline` 通过。
- 使用 macOS 上的 Chrome 模拟 Windows Tauri IPC，对生产构建检查浅色、纯黑、深色程度 36。验证尺寸包括 1600×900、1366×768、1024×768、800×600，以及 759px 和实际阅读器断点 960px 两侧。
- 通过项目锁定的 Tauri 拖动脚本验证空白区双击、最大化图标切换、按钮和输入框的鼠标交互。实际操作验证 `Ctrl+K`、`Ctrl+F`、缩放、跳页和 AI 菜单。三种首页主题的 axe 扫描均为 0 项违规。
- `npm run verify:reader` 为 27 项通过、2 项失败。干净的 `297192d` 基线复现了相同的跳页文本层、画布墨点取样失败。
- macOS `cargo test` 为 9 项通过、2 项失败，两项登录钥匙串写入测试均返回错误 `100001`。

## Windows 验收待办

- 新工作流使用 `windows-latest` 运行 `npm run check`，调用 NSIS 构建并上传 `*-setup.exe`，构建和产物尚待 runner 验证。 [Tauri Windows 安装包文档](https://v2.tauri.app/distribute/windows-installer/)
- 在 Windows WebView2 验证真实拖窗、双击最大化、物理触控板捏合、窗口缩放时的标题栏布局，以及系统浅色和深色下的 DWM Acrylic。 [Windows DWM 背景材质文档](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwm_systembackdrop_type)
