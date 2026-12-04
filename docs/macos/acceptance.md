# macOS 适配验收记录

> 对应任务书：[macos-adaptation-tasks.md](./macos-adaptation-tasks.md)。
> 记录原则：只有实际跑过的检查才写“通过”，未执行或无法执行的一律写“未验证”，不把推断当结论。

- 日期：2026-11-29
- 机器：Apple Silicon（arm64），macOS 27.2.1（Build 26B131）
- 基线：`main@71325f4`
- 分支：`feat/macos-adaptation`
- 工作树：`/Users/xiazihan/Documents/research-workspace-macos`
- 提交：`f2f9e16`、`12cda19`、`116fb86`、`47cfdb4`、`50dbae1`、`7b9e4ab`、`4bf5ee3`、`72dd30e` 及本次验收更新提交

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

| 检查项                                  | 结果   | 证据 / 说明                                                                                                                                                                    |
| --------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 窗口存在且尺寸正确                      | 通过   | CGWindowList：owner=`Research Workspace`，layer=0，1280×849                                                                                                                    |
| 系统圆角、无右上角自绘按钮              | 通过   | [01-window-macos.png](./screenshots/01-window-macos.png)：四角为系统圆角，右上角无按钮                                                                                         |
| 窗口阴影                                | 未验证 | 窗口级截图不含阴影，需要整屏截图或目测                                                                                                                                         |
| 左上角原生红黄绿、垂直居中、不压侧栏    | 通过   | 像素测量：三个圆点中心 y=17.75，34px 拖动条中心 y=17；左侧留白 78px，未压侧栏                                                                                                  |
| 红色关闭：隐藏窗口、进程与 sidecar 保留 | 通过   | 点 AXCloseButton 后窗口从 on-screen 列表消失，主进程与 sidecar 各 1 个                                                                                                         |
| 黄色最小化：可最小化并恢复              | 通过   | 点 AXMinimizeButton 后无 on-screen 窗口；再次 `open` 后窗口恢复（`focus_main_window` 执行 unminimize）                                                                         |
| 绿色缩放：窗口在正常与最大化间切换      | 通过   | AXZoomButton 往返后尺寸 1280×849 ↔ 1352×849                                                                                                                                    |
| 绿色系统全屏：进入/退出，红绿灯隐藏     | 通过   | View → Toggle Full Screen 后 `AXFullScreen=true`，红绿灯消失；再次切换恢复                                                                                                     |
| Option+点绿色缩放                       | 未验证 | 未单独发送 Option+click                                                                                                                                                        |
| 全屏下拖动条收起、退出恢复              | 通过   | [02-fullscreen-macos.png](./screenshots/02-fullscreen-macos.png)；内容相对窗口顶部偏移普通态 39.5px，全屏态同为 39.5px                                                         |
| 拖动条拖动                              | 通过   | CGEvent 拖拽后窗口 x 从 15 移到 96                                                                                                                                             |
| 双击拖动条缩放                          | 通过   | 双击后窗口宽度 1280 → 1352                                                                                                                                                     |
| 浅色/深色/纯黑三主题下无接缝            | 通过   | [01](./screenshots/01-window-macos.png)、[03](./screenshots/03-dark-macos.png)、[04](./screenshots/04-black-macos.png)；拖动条底色与页面一致                                   |
| 最小尺寸 960×640 布局                   | 通过   | [05-min-size-macos.png](./screenshots/05-min-size-macos.png)：侧栏与主内容正常，无溢出                                                                                         |
| 侧栏收起：展开按钮与顶部留白            | 通过   | 展开按钮移入 34px 窗口条（红绿灯右侧），不再与标题栏重叠；桌面壳取消 44px 预留，内容紧贴窗口条；[12-titlebar-sidebar-fix.png](./screenshots/12-titlebar-sidebar-fix.png)       |
| 全屏侧栏开关                            | 通过   | View 菜单新增“显示/隐藏侧栏”，全屏下可展开/收起；页面标题栏保持收起，无顶部空白；[13-fullscreen-no-top-gap.png](./screenshots/13-fullscreen-no-top-gap.png)                    |
| 复习页左右留白                          | 通过   | 内容与论文库/笔记页共用 920px 居中容器、24px 内边距；1280×849 下标题距主面板左缘 74px，计数距右缘 74px；[14-review-page-padding.png](./screenshots/14-review-page-padding.png) |

## 3. 功能（T3、T4）

| 检查项                             | 结果 | 证据 / 说明                                                                                                                                                                                           |
| ---------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 钥匙串往返、删除不存在项、覆盖写入 | 通过 | `cargo test` 的 3 项 macOS 钥匙串测试真实读写登录钥匙串并通过                                                                                                                                         |
| 设置页保存 Key、重启后仍为已配置   | 通过 | dev 构建（`.dev` 标识符，钥匙串目标带 `.dev`）：保存后显示“已配置：保存在 macOS 钥匙串”；Cmd+Q 重启后仍为已配置                                                                                       |
| 设置页删除 Key 后回到未配置        | 通过 | 点“删除已保存的 Key → 确认删除”后显示“还没有配置 API Key”，sidecar 重启完成                                                                                                                           |
| 钥匙串访问 App 中可见对应条目      | 通过 | [06-keychain-entry-macos.png](./screenshots/06-keychain-entry-macos.png)：条目 `ResearchWorkspace/Provider/deepseek.dev`，种类为“应用程序密码”，账户 `research-workspace-api-key`，位置与修改时间正确 |
| 前端无法取回 Key 明文              | 通过 | 沿用现有 `AiSettingsPanel` 测试与 IPC 边界；本次未新增读取明文的命令                                                                                                                                  |
| 备份导出落到 `~/Downloads`         | 通过 | `research-workspace-20261129-1543.rwbackup`（800 字节），文件头为 `RWBACKUP`                                                                                                                          |
| 笔记导出落到 `~/Downloads`         | 通过 | `rw export sample.md`（167 字节），包含选段引用与笔记正文                                                                                                                                             |
| 阅读报告导出落到 `~/Downloads`     | 通过 | `rw export sample-阅读报告.md`（170 字节），内容为标题、年份、批注数与导出时间                                                                                                                        |
| BibTeX 导出落到 `~/Downloads`      | 通过 | `论文库.bib`（70 字节），中文文件名与 `@article` 内容正确                                                                                                                                             |
| 备份文件可重新导入并通过恢复预览   | 通过 | 文件选择器选中后出现“校验并完成恢复”预览；已点“取消”，未实际应用                                                                                                                                      |

本轮钥匙串与导出验证全部在 dev 构建中完成：数据目录是 `com.researchworkspace.desktop.dev`，钥匙串目标带 `.dev` 后缀，未触碰 release 的 `com.researchworkspace.desktop` 数据与真实凭据。测试论文仍留在 dev 数据中，release 库未变化。删除 Key 后重启钥匙串访问重新搜索，条目已消失（[07-keychain-deleted-macos.png](./screenshots/07-keychain-deleted-macos.png)）。

T4 复现说明：

- 源码核实：`src/services/download.ts` 与 `src/services/backupFormat.ts` 均使用 blob URL + `<a download>`；`wry 0.57.0` 的 `navigation_policy` 在没有下载处理器时对 `shouldPerformDownload` 返回 `Cancel`；`main.rs` 原先没有注册 `on_download`。
- 本次在 `src-tauri/src/main.rs` 注册了只放行 `blob:` 的下载处理器。
- **未完成的复现步骤**：任务书要求在改动前于界面上点一次“导出备份”记录现象。辅助功能已授予，但改动前的构建已被覆盖，没有补做这一步。
- 改动后四种导出（备份、笔记、阅读报告、BibTeX）均已实际落盘，备份也能重新进入恢复预览，处理器工作正常。

## 4. 生命周期（T5）

| 检查项                                     | 结果 | 证据 / 说明                                                                                                 |
| ------------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------- |
| 重复从 Finder 启动只聚焦已有窗口           | 通过 | 第二次 `open` 后主进程仍为 1 个、sidecar 仍为 1 个                                                          |
| 红色关闭 / Cmd+W 只隐藏，`open` 恢复       | 通过 | 两种方式都能让窗口从 on-screen 列表消失，主进程与 sidecar 各保持 1 个；再次 `open` 后窗口恢复，页面状态保留 |
| 黄色最小化后恢复                           | 通过 | AXMinimizeButton 后无 on-screen 窗口，`open` 触发 unminimize 恢复                                           |
| Cmd+Q 退出后 `pgrep -f rw-node.exe` 无输出 | 通过 | Cmd+Q 后主进程与 sidecar 计数均为 0                                                                         |
| 隐藏窗口期间 sidecar 继续运行              | 通过 | 隐藏与最小化期间 `pgrep -f sidecar/rw-node.exe` 始终为 1                                                    |
| Cmd+C / Cmd+V / Cmd+A / Cmd+Z 在输入框可用 | 通过 | 剪贴板 `PASTE`：Cmd+V 写入成功；Cmd+A/C/Del 后为空；再 Cmd+V 恢复；Cmd+Z 撤销为空                           |

## 5. 打包与图标（T6）

| 检查项                                  | 结果 | 证据 / 说明                                                                                                                                                                         |
| --------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LSMinimumSystemVersion` 为 14.4        | 通过 | `PlistBuddy` 读取：`14.4`                                                                                                                                                           |
| Bundle identifier 未改动                | 通过 | `PlistBuddy` 读取：`com.researchworkspace.desktop`                                                                                                                                  |
| macOS 图标已打入包内                    | 通过 | `Contents/Resources/icon.icns`，1,678,909 字节；生成脚本已检查四角 alpha 为 0                                                                                                       |
| Dock 图标大小与系统应用一致、圆角未截断 | 通过 | Dock AX：Research Workspace 为 48×64，与相邻应用完全一致；[08-dock-icons-macos.png](./screenshots/08-dock-icons-macos.png) 目测圆角未截断                                           |
| Finder 中的图标显示                     | 通过 | [09-finder-icons-macos.png](./screenshots/09-finder-icons-macos.png)：与 Finder、Safari、计算器同尺寸并排，留白与圆角观感一致，无放大或截断（通过符号链接对比，图标带快捷方式角标） |
| 内置 node 可执行位                      | 通过 | `Contents/Resources/sidecar/rw-node.exe` 权限 `-rwxr-xr-x`                                                                                                                          |
| `codesign -dv` 可读                     | 通过 | 输出 `Signature=adhoc`、`Format=app bundle with Mach-O thin (arm64)`                                                                                                                |

## 6. 阅读器回归

| 检查项                                | 结果   | 证据 / 说明                                                                                                                                                                                                   |
| ------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 导入 PDF                              | 通过   | dev 构建导入 `/tmp/rw-export-sample.pdf`，自动进入阅读器                                                                                                                                                      |
| 文本渲染与选段                        | 通过   | 页面正常渲染；拖选标题行后出现“高亮 / 笔记”工具条                                                                                                                                                             |
| 创建批注与笔记                        | 通过   | 保存笔记后侧栏显示“全部笔记 1”，笔记导出文件包含选段与正文                                                                                                                                                    |
| 翻页                                  | 通过   | 三页测试 PDF：下一页 1→2→3，上一页 3→2；页码框输入 3 回车后跳到第 3 页                                                                                                                                        |
| 缩放                                  | 通过   | 放大 154%→200%，缩小 200%→150%，勾选“适应宽度”回到 154%；[10-reader-page-zoom-macos.png](./screenshots/10-reader-page-zoom-macos.png)                                                                         |
| AI 精读（mock）                       | 通过   | dev 默认 mock：提问“这一页的核心内容是什么？”后返回本地模拟回答，含选段原文、`[1] 第 3 页` 引用与“本地模拟（未连接在线模型）”出处；[11-ai-reading-mock-macos.png](./screenshots/11-ai-reading-mock-macos.png) |
| 设置页与目录面板滚动条观感            | 未验证 | 需要人工目测                                                                                                                                                                                                  |
| 现有 LocalStorage、IndexedDB 数据可见 | 未验证 | 本轮只在 dev 数据目录操作；release 数据未打开验证（标识符与数据目录均未改动）                                                                                                                                 |

## 7. 待补的人工验收步骤

1. **滚动条观感**：查看设置页与目录面板滚动条在 WKWebView 下的显示。
2. **已有数据**：确认现有 LocalStorage、IndexedDB 数据在新构建中仍可见（标识符与数据目录均未改动）。
3. **Option+点绿色**：单独验证 Option+click 的缩放行为。
4. **改动前 T4 复现**（可选）：如需补齐审查证据，可在 `main@71325f4` 的构建上点一次“导出备份”，确认文件是否缺失。

## 8. 已知现象（不是缺陷）

- 开发/本地构建是 ad-hoc 签名，钥匙串条目的访问控制绑定签名；每次重新编译后系统可能重新询问是否允许访问。
- Overlay 标题栏在窗口失焦时，点击标题区不能拖动窗口（tauri 上游 issue #4316）；拖动条本身不受影响。
- 关窗口只隐藏，sidecar 继续运行，在线模式下服务仍在线；这是 D2 的预期行为。
