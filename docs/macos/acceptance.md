# macOS 适配验收记录

> 对应任务书：[macos-adaptation-tasks.md](./macos-adaptation-tasks.md)。
> 记录原则：只有实际跑过的检查才写“通过”，未执行或无法执行的一律写“未验证”，不把推断当结论。

- 日期：2026-11-29
- 机器：Apple Silicon（arm64），macOS 27.2.1（Build 26B131）
- 基线：`main@71325f4`
- 分支：`feat/macos-adaptation`
- 工作树：`/Users/xiazihan/Documents/research-workspace-macos`
- 提交：`f2f9e16`、`12cda19`、`116fb86`、`47cfdb4`、`50dbae1`、`7b9e4ab`、`4bf5ee3`

## 1. 自动检查与构建

| 检查                          | 结果 | 证据                                                                              |
| ----------------------------- | ---- | --------------------------------------------------------------------------------- |
| `npm run check`               | 通过 | 类型检查、ESLint、Prettier 均通过；99 个测试文件、1733 项测试全部通过             |
| `cd src-tauri && cargo check` | 通过 | 无警告                                                                            |
| `cd src-tauri && cargo test`  | 通过 | 11 项测试通过，含 3 项真实读写钥匙串的测试                                        |
| `npm run desktop:prepare`     | 通过 | 生成 `src-tauri/sidecar/rw-node.exe`（darwin/arm64，v26.13.1）                    |
| `npm run desktop:build`       | 通过 | 产出 `src-tauri/target/release/bundle/macos/Research Workspace.app`（149.07 MiB） |

Windows 路径零改动核对（`git diff main --stat`）：

- `src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`src-tauri/icons/icon.ico` 均无改动。
- `credentials.rs` 的 `#[cfg(windows)]` 模块无改动，只新增了 `#[cfg(target_os = "macos")]` 模块。
- 允许的共享文件改动只有：`main.rs` 的 cfg 拆链与平台块、`Cargo.toml` 的 macOS 依赖、`.gitattributes` 的 icns 行、前端平台分支。

## 2. 窗口外观（T1、T2）

| 检查项                               | 结果   | 证据 / 说明                                                                            |
| ------------------------------------ | ------ | -------------------------------------------------------------------------------------- |
| 窗口存在且尺寸正确                   | 通过   | CGWindowList：owner=`Research Workspace`，layer=0，1280×849                            |
| 系统圆角、无右上角自绘按钮           | 通过   | [01-window-macos.png](./screenshots/01-window-macos.png)：四角为系统圆角，右上角无按钮 |
| 窗口阴影                             | 未验证 | 窗口级截图不含阴影，需要整屏截图或目测                                                 |
| 左上角原生红黄绿、垂直居中、不压侧栏 | 通过   | 像素测量：三个圆点中心 y=17.75，34px 拖动条中心 y=17；左侧留白 78px，未压侧栏          |
| 红/黄/绿与 Option+点绿色可用         | 未验证 | `osascript` 仍无辅助访问权限，无法自动点击                                             |
| 全屏下拖动条收起、退出恢复           | 未验证 | 单测覆盖了 `data-fullscreen` 的同步逻辑；真机视觉未验证                                |
| 拖动条拖动、双击缩放                 | 未验证 | 需要人工操作                                                                           |
| 浅色/深色/纯黑三主题下无接缝         | 未验证 | 本次只截了浅色主题；另外两个主题需要人工操作                                           |
| 最小尺寸 960×640 布局                | 未验证 | 需要人工操作                                                                           |

## 3. 功能（T3、T4）

| 检查项                                               | 结果   | 证据 / 说明                                                          |
| ---------------------------------------------------- | ------ | -------------------------------------------------------------------- |
| 钥匙串往返、删除不存在项、覆盖写入                   | 通过   | `cargo test` 的 3 项 macOS 钥匙串测试真实读写登录钥匙串并通过        |
| 设置页保存 Key、重启后仍为已配置                     | 未验证 | 需要人工点击设置页                                                   |
| 钥匙串访问 App 中可见对应条目                        | 未验证 | 需要人工查看                                                         |
| 前端无法取回 Key 明文                                | 通过   | 沿用现有 `AiSettingsPanel` 测试与 IPC 边界；本次未新增读取明文的命令 |
| 备份/笔记/阅读报告/BibTeX 四种导出落到 `~/Downloads` | 未验证 | 应用内点击无法自动化；仅完成源码核实与处理器注册，见下方 T4 说明     |
| 备份文件可重新导入                                   | 未验证 | 依赖上一项                                                           |

T4 复现说明：

- 源码核实：`src/services/download.ts` 与 `src/services/backupFormat.ts` 均使用 blob URL + `<a download>`；`wry 0.57.0` 的 `navigation_policy` 在没有下载处理器时对 `shouldPerformDownload` 返回 `Cancel`；`main.rs` 原先没有注册 `on_download`。
- 本次在 `src-tauri/src/main.rs` 注册了只放行 `blob:` 的下载处理器。
- **未完成的复现步骤**：任务书要求在改动前于界面上点一次“导出备份”记录现象。屏幕录制权限已授予，但本机仍未授予辅助访问权限，无法自动点击原生窗口，因此这一条标记为未验证，需要在人工验收时补做并将结果写回本节。

## 4. 生命周期（T5）

| 检查项                                     | 结果   | 证据 / 说明                                                                  |
| ------------------------------------------ | ------ | ---------------------------------------------------------------------------- |
| 重复从 Finder 启动只聚焦已有窗口           | 通过   | 第二次 `open` 后主进程仍为 1 个、sidecar 仍为 1 个                           |
| 应用退出后 sidecar 一并退出                | 通过   | `osascript -e 'quit app "Research Workspace"'` 后主进程与 sidecar 计数均为 0 |
| Cmd+Q 退出后 `pgrep -f rw-node.exe` 无输出 | 未验证 | 无法发送键盘事件；上面的 AppleScript 退出是代理验证，不等于 Cmd+Q            |
| 关窗后进程仍在、点 Dock 恢复、页面状态保留 | 未验证 | 无法点击红色按钮与 Dock 图标                                                 |
| 隐藏窗口期间 sidecar 继续运行              | 未验证 | 依赖上一项                                                                   |
| Cmd+C / Cmd+V / Cmd+A / Cmd+Z 在输入框可用 | 未验证 | 需要人工操作                                                                 |

## 5. 打包与图标（T6）

| 检查项                                         | 结果   | 证据 / 说明                                                                   |
| ---------------------------------------------- | ------ | ----------------------------------------------------------------------------- |
| `LSMinimumSystemVersion` 为 14.4               | 通过   | `PlistBuddy` 读取：`14.4`                                                     |
| Bundle identifier 未改动                       | 通过   | `PlistBuddy` 读取：`com.researchworkspace.desktop`                            |
| macOS 图标已打入包内                           | 通过   | `Contents/Resources/icon.icns`，1,678,909 字节；生成脚本已检查四角 alpha 为 0 |
| Dock/Finder 图标大小与系统应用一致、圆角未截断 | 未验证 | 需要人工目测                                                                  |
| 内置 node 可执行位                             | 通过   | `Contents/Resources/sidecar/rw-node.exe` 权限 `-rwxr-xr-x`                    |
| `codesign -dv` 可读                            | 通过   | 输出 `Signature=adhoc`、`Format=app bundle with Mach-O thin (arm64)`          |

## 6. 阅读器回归

以下全部未验证，需要人工在构建后的 .app 里执行：

- 导入 PDF、翻页、缩放、选段高亮、笔记、AI 精读（mock）。
- 设置页与目录面板滚动条在 WKWebView 下的观感。
- 现有 LocalStorage、IndexedDB 数据可见（标识符未改，也未设置 `data_store_identifier`，配置层面已核对）。

## 7. 待补的人工验收步骤

1. 屏幕录制权限已授予，浅色主题窗口截图已完成；仍需授予终端“辅助功能”权限，补做第 2、4 节的交互检查，以及深色/纯黑主题、全屏与最小尺寸截图。
2. 在未改动的 `main` 构建上补做 T4 的导出复现，记录到第 3 节。
3. 用 Cmd+Q 真正退出一次，确认 `pgrep -f rw-node.exe` 无输出。
4. 在钥匙串访问 App 中确认 `ResearchWorkspace/Provider/<provider>.dev` 条目，并验证删除 Key 后条目消失。
5. 检查已有 LocalStorage、IndexedDB 数据在新构建中仍可见。

## 8. 已知现象（不是缺陷）

- 开发/本地构建是 ad-hoc 签名，钥匙串条目的访问控制绑定签名；每次重新编译后系统可能重新询问是否允许访问。
- Overlay 标题栏在窗口失焦时，点击标题区不能拖动窗口（tauri 上游 issue #4316）；拖动条本身不受影响。
- 关窗口只隐藏，sidecar 继续运行，在线模式下服务仍在线；这是 D2 的预期行为。
