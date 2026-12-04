# macOS 适配施工任务书

> 本文档由审查产出，交给施工 agent 执行。**所有改动都是针对 macOS 的适配**，不得改变已适配 Windows 的行为。
> 审查依据：`main@71325f4`，Tauri 2.12.4 / tao 0.37.1 / wry 0.57.0（源码已读），本机 macOS arm64。

## 0. 硬性约束

1. **另开工作树，不在 `main` 上直接改。**

   ```bash
   git worktree add ../research-workspace-macos -b feat/macos-adaptation main
   ```

   - 本文档是 `main` 工作区里的未提交文件，工作树里没有它，请用绝对路径读取：
     `/Users/xiazihan/Documents/论文阅读器开发/docs/macos/macos-adaptation-tasks.md`。
   - 工作树里没有 `node_modules` 和 `src-tauri/sidecar`，需要 `npm ci` 和 `npm run desktop:prepare`。

2. **Windows 路径零改动。** 具体做法：
   - Rust 改动全部放进 `#[cfg(target_os = "macos")]`，或者新增 macOS 专用文件。
   - 配置用 Tauri 的平台合并文件 `src-tauri/tauri.macos.conf.json`（仅 macOS 构建合并）。
   - 前端的 Windows 分支保持原样，macOS 分支单独写。新增测试，现有测试不改断言。
3. **每处改动都注明是针对 macOS：** 代码注释写 `macOS 适配：…` 或 `macOS adaptation: …`，提交信息前缀 `feat(macos):` / `fix(macos):`，新增文件在头部注释说明。
4. **不要提交**：`src-tauri/sidecar/`、`src-tauri/target/`、`dist/`（均已被 `.gitignore` 忽略）。
5. 提交前必须通过 `npm run check`（类型检查、ESLint、Prettier、vitest）。本文档也要过 Prettier。

## 1. 已定的默认决定

下列决定已按推荐值写进任务，用户若另有意见会另行通知。

| 编号 | 决定                                                          |
| ---- | ------------------------------------------------------------- |
| D1   | 窗口外观采用**系统原生红黄绿 + 系统圆角**，不自绘             |
| D2   | 关闭窗口只隐藏，Cmd+Q 才退出，点 Dock 图标恢复窗口            |
| D3   | 最低系统版本 macOS 14.4                                       |
| D4   | 分发范围：本机 Apple Silicon，不做公证，不做 Intel/通用二进制 |
| D5   | 导出下载只注册 `on_download`，不引入对话框或文件系统插件      |

## 2. 已核实事实（任务依据）

- 窗口创建在 `src-tauri/src/main.rs:1353-1365`，对所有平台设了 `.decorations(false)`。tao 在 macOS 上把它映射为 `NSWindowStyleMask::Borderless`，所以没有系统圆角、没有红黄绿、没有原生全屏。
- `src/app/WindowBar.tsx` 画的是 Windows 风格的右上角三个按钮，样式在 `src/styles/desktop.css:333-395`，由 `src/app/App.tsx:1068-1075` 在桌面壳里渲染。
- `src-tauri/capabilities/default.json` 用了 `core:default`。它已包含 `core:window:allow-is-fullscreen` 和 `allow-internal-toggle-maximize`。**因此本次不需要新增 capability，也不要改这个文件。**
- `src-tauri/src/credentials.rs:257-272`：非 Windows 平台的存取全部返回错误，文案还写着"Linux"。macOS 上无法保存 API Key。
- `src/features/settings/AiSettingsPanel.tsx:760` 写死"Windows 凭据管理器"。`AiSettingsPanel.test.tsx` 里没有对这句话的断言。
- `src-tauri/tauri.conf.json:21` 的 `bundle.targets` 只有 `nsis`。
- `src-tauri/icons/icon.icns` 的图案占满整个 1024 画布（不透明范围 x 为 0 到 1023），没有 macOS 要求的四周留白。
- `pdfjs-dist@6.4.299` 的普通构建用了 `Promise.withResolvers`。Vite 8 默认只把语法降到 safari16.4，不补运行时 API。
- `Cargo.lock` 已含 `security-framework 3.7.0`（reqwest 的传递依赖），新增依赖大概率不需要联网下载。
- 本机 `~/Library/WebKit/com.researchworkspace.desktop` 已存在，这是用户现有的 LocalStorage 和 IndexedDB。**不要设置 `data_store_identifier`**，否则会换新的存储位置，用户现有数据会看不到。

## 3. 任务清单

| 编号 | 内容                                    | 阻断程度 | 建议提交前缀             |
| ---- | --------------------------------------- | -------- | ------------------------ |
| T1   | 窗口外观：原生圆角与红黄绿（Rust）      | 必做     | `feat(macos): window`    |
| T2   | 前端标题栏：macOS 拖动条与全屏收起      | 必做     | `feat(macos): titlebar`  |
| T3   | 钥匙串存取 API Key + 设置页文案         | **阻断** | `feat(macos): keychain`  |
| T4   | 导出下载：注册 `on_download`            | **阻断** | `fix(macos): download`   |
| T5   | 关窗口只隐藏、Dock 点击恢复、Cmd+Q 退出 | 必做     | `feat(macos): lifecycle` |
| T6   | 打包配置、最低系统版本、应用图标        | 必做     | `feat(macos): bundle`    |
| T7   | 快捷键标识显示 ⌘                        | 次要     | `feat(macos): shortcuts` |
| T8   | README 与手工验收记录                   | 必做     | `docs(macos): ...`       |

建议顺序：T3、T4 先做（功能阻断），再 T1、T2、T5，最后 T6 到 T8。

## T1 窗口外观（`src-tauri/src/main.rs`）

目标：macOS 使用系统原生圆角、阴影、红黄绿，绿色按钮走系统全屏。

做法：在 `builder.build()?` 之前，用 `#[cfg(target_os = "macos")]` 代码块覆盖窗口属性，**不要改动现有的 `.decorations(false)` 链**（Windows 行保持原样）：

```rust
#[cfg(target_os = "macos")]
{
    // macOS 适配：系统原生红黄绿与圆角；内容延伸到标题栏之下，由页面画拖动条。
    builder = builder
        .decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(18.0, 20.0));
}
```

- `traffic_light_position` 的数值只是起点，按 34px 高的拖动条实际截图后微调，让三个圆点垂直居中。
- tao 的实现里，`TitleBarStyle::Overlay` 会设置 `titlebar_transparent` 和 `fullsize_content_view`；`traffic_light_position` 需要 `decorations(true)`。
- 同时更新 `main.rs:1359-1362` 的注释，说明 macOS 走原生标题栏、其余平台仍自绘。
- 已知限制：Overlay 模式下窗口失焦时，点标题区拖不动窗口（tauri 上游 issue #4316）。请在验收里如实记录，不要试图用私有 API 绕开。
- 不要启用 `macos-private-api`，不要设置 `transparent(true)`。
- 若暗色主题启动时窗口有白闪，可评估 `WebviewWindowBuilder::background_color`，这是可选项，先看实际是否出现。

## T2 前端标题栏（`src/app/WindowBar.tsx`、`src/app/App.tsx`、`src/styles/desktop.css`）

目标：macOS 上页面只提供拖动区和红绿灯留白，不再画右上角三个按钮；Windows 渲染不变。

1. **平台标记。** 新增 `src/services/desktop/platform.ts`，导出 `isMacOS()`，用 `navigator.userAgent` 判断（WKWebView 的 UA 含 `Macintosh`）。在 `App.tsx` 的桌面分支里给 `document.documentElement` 设置 `data-platform="macos"`，并在组件卸载时清掉。不要把平台判断塞进 `theme-init.js`。
2. **WindowBar 分支。** 在 `WindowBar.tsx` 里，`isMacOS()` 为真时只渲染拖动条（保留 `data-tauri-drag-region="true"`），不渲染 `.window-bar__buttons`，不调用 `onResized` 订阅。Windows 分支的 JSX 和订阅逻辑保持原样。
3. **全屏收起留白。** 系统全屏时红绿灯消失（自动隐藏进菜单栏），拖动条应收窄或隐藏以免浪费 34px。用 `getCurrentWindow().isFullscreen()` 加 `onResized` 同步，给拖动条加 `data-fullscreen`。`core:default` 已含 `allow-is-fullscreen`，无需改 capability。
4. **样式。** 在 `desktop.css` 末尾追加 macOS 专用规则（带注释"macOS 适配"）：
   - `html[data-platform='macos'] .window-bar`：左侧 padding 约 78px 给红绿灯，高度与 `traffic_light_position` 对齐。
   - `html[data-platform='macos'] .window-bar[data-fullscreen='true']`：收起。
   - 不改 `.window-bar`、`.window-bar__btn*` 现有规则。
5. **测试。** `WindowBar.test.tsx` 现有三个用例不改断言；新增用例：模拟 macOS UA 时不出现三个按钮但仍有拖动属性；全屏态收起。用 `vi.stubGlobal('navigator', ...)` 或抽出可注入的平台函数，用完恢复。

## T3 钥匙串存取 API Key（`src-tauri/Cargo.toml`、`src-tauri/src/credentials.rs`、设置页）

**阻断**：现在 macOS 上保存、读取、删除 Key 全部返回错误，在线模式无法进入。

### Rust

1. `Cargo.toml` 新增：

   ```toml
   [target.'cfg(target_os = "macos")'.dependencies]
   # macOS 适配：钥匙串（generic password）。Cargo.lock 已含 3.7.0。
   security-framework = "3"
   ```

2. `credentials.rs`：
   - 把 `#[cfg(not(windows))] mod platform` 改为 `#[cfg(not(any(windows, target_os = "macos")))]`，**Windows 的 `mod platform` 一行不动**。
   - 新增 `#[cfg(target_os = "macos")] mod platform`，实现与 Windows 相同的 `get` / `set` / `delete` 三个函数签名：
     - service 用传入的 `target_name`，account 用常量 `"research-workspace-api-key"`（与 Windows 的 UserName 一致）。
     - 读取用 `security_framework::passwords::generic_password(PasswordOptions::new_generic_password(service, account))`。`get_generic_password` 在该版本里是 `doc(hidden)`，不要用。
     - 写入用 `set_generic_password`（已存在则更新）。删除用 `delete_generic_password`。
     - 错误码 `-25300`（`errSecItemNotFound`）：读取返回 `Ok(None)`，删除返回 `Ok(())`。可以定义常量并写明含义，也可以直接引入 `security-framework-sys`。
     - 读到的 `Vec<u8>` 转成 `String` 后，**清零字节缓冲**，与 Windows 实现一致；非 UTF-8 时返回"系统凭据不是有效的文本，已拒绝使用。"。
     - 错误文案不得包含密钥内容，沿用"读取/写入/删除系统凭据失败（macOS 钥匙串错误 {code}）。"的格式。
   - `target_name`、`LEGACY_DEEPSEEK_TARGET`、debug 与 release 的 `.dev` 区分、DeepSeek 旧目标迁移逻辑都是平台无关的，**不要改**。
   - 更新文件头注释：写明 macOS 使用钥匙串，Linux 仍未接入。
3. 测试：仿照 Windows 的三个用例，在 macOS 模块里加同样三个（往返、删除不存在项、覆盖写入）。用 `ResearchWorkspace/__test__/{uuid}` 作 service，测完删除，绝不触碰真实目标。这些测试会真实读写登录钥匙串，首次运行可能弹授权框，在验收记录里注明。

### 前端文案

- `src/features/settings/AiSettingsPanel.tsx:760` 的"保存在 Windows 凭据管理器，应用无法读回明文。"在 macOS 上显示"保存在 macOS 钥匙串，应用无法读回明文。"，其余平台文案不变。
- 平台判断复用 T2 的 `isMacOS()`。在 `AiSettingsPanel.test.tsx` 新增 macOS 用例，现有用例不改。

### 已知现象（写进 README 和验收记录）

- 开发构建是 ad-hoc 签名，钥匙串条目的访问控制绑定签名。每次重新编译后，系统可能重新询问是否允许访问，这是预期行为，不是 bug。

## T4 导出下载（`src-tauri/src/main.rs`）

**阻断（按源码推断，需先复现）**：`src/services/download.ts` 和 `src/services/backupFormat.ts:420` 都是"blob URL 加 `<a download>` 点击"。

- 读 wry 0.57.0 `src/wkwebview/navigation.rs:51-79`：`<a download>` 在 WKWebView 里满足 `shouldPerformDownload`。此时若没有注册下载处理器（`has_download_handler == false`），策略是 `Cancel`。
- `main.rs` 没有调用 `on_download`，`tauri-2.12.4/src/manager` 里也没有默认处理器。所以 macOS 上备份导出、笔记导出、阅读报告、BibTeX 导出预计都会静默失败。
- Windows 的 WebView2 自带下载行为，不受影响，所以这个问题在 Windows 上看不到。

做法：

1. **先复现。** 在未改动的构建上点一次"导出备份"，记录现象（无文件、无报错），写进验收记录。若实际能下载，则只需把本节降级为"确认无需改动"。
2. 在 `setup` 里 `builder.build()` 之前，加 macOS 专用块：

   ```rust
   #[cfg(target_os = "macos")]
   {
       // macOS 适配：WKWebView 没有下载处理器时会取消 <a download>。
       // 只放行页面自己生成的 blob: 地址，其余一律拒绝，保持现有的最小权限边界。
       builder = builder.on_download(|_webview, event| match event {
           tauri::webview::DownloadEvent::Requested { url, .. } => url.scheme() == "blob",
           _ => true,
       });
   }
   ```

   `DownloadEvent` 是 `#[non_exhaustive]`，所以必须有 `_` 分支。

3. 默认落点是 `~/Downloads/<文件名>`，重名由 wry 自动追加 `(1)`。本轮不改落点。
4. **不要**为此新增对话框、文件系统或 opener 插件，也不要 `Command::new("open")`。`main.rs` 头部注释明确声明了"只启动 sidecar"这条边界。
5. 验收：分别导出备份（`.rwbackup`）、笔记、阅读报告、`论文库.bib`（中文文件名），确认文件出现在 `~/Downloads`，名称与扩展名正确，内容与应用内一致（备份文件要能再导入）。

## T5 窗口生命周期（`src-tauri/src/main.rs`）

目标（D2）：点红色关闭按钮或 Cmd+W 只隐藏窗口；Cmd+Q 才真正退出；点 Dock 图标恢复窗口。

1. **拆链。** 现在是一条 `tauri::Builder::default().plugin(...)....build(...)` 链。cfg 属性不能挂在链中间的方法上，所以先把它拆成 `let mut app_builder = tauri::Builder::default()....setup(...);`，再在 macOS 块里追加，最后 `.build(...)`。这一步只拆分，不改语义，插件顺序保持不变（single-instance 必须仍是第一个）。
2. **关窗隐藏：**

   ```rust
   #[cfg(target_os = "macos")]
   {
       // macOS 适配：关窗口不退出应用，Cmd+Q 才退出。
       app_builder = app_builder.on_window_event(|window, event| {
           if let tauri::WindowEvent::CloseRequested { api, .. } = event {
               if window.label() == "main" {
                   api.prevent_close();
                   let _ = window.hide();
               }
           }
       });
   }
   ```

3. **Dock 恢复：** 在 `app.run` 的回调里，`RunEvent::Exit` 分支旁加：

   ```rust
   #[cfg(target_os = "macos")]
   if let RunEvent::Reopen { has_visible_windows, .. } = event {
       // macOS 适配：点 Dock 图标时，若没有可见窗口，复用现有的 focus_main_window。
       if !has_visible_windows {
           focus_main_window(handle);
       }
   }
   ```

4. Cmd+Q 和 Cmd+W 不用自己加：Tauri 默认菜单在 macOS 上已含 Quit、Close Window，以及 View 菜单里的全屏项。**不要自定义菜单**，也不要关闭默认菜单，否则 Cmd+C/V 会失效。
5. 验收（必须实测，不能只读代码）：
   - 关窗后 Dock 图标仍亮，点击能恢复窗口，页面状态保留。
   - Cmd+Q 后 `pgrep -f rw-node.exe` 无输出，说明 `RunEvent::Exit` 里的 `manager.shutdown()` 生效。若 Cmd+Q 没有触发 Exit，就要补 `RunEvent::ExitRequested` 里的清理，并写进验收记录。
   - 系统全屏状态下点红色按钮：观察是否留下空白桌面。若有，先 `set_fullscreen(false)` 再隐藏。
   - 隐藏窗口期间 sidecar 继续运行。在线模式下这意味着服务仍在线，在验收记录里写明，不要擅自改成隐藏时停服务。
   - 再次从 Finder 启动应用，单实例插件应聚焦已有窗口，不应出现第二个进程。

## T6 打包配置、最低系统版本、应用图标

### 6.1 `src-tauri/tauri.macos.conf.json`（新增）

Tauri CLI 在 macOS 上会把这个文件合并进 `tauri.conf.json`（JSON merge patch：对象逐字段合并，**数组整体替换**）。Windows 构建不会读它。

```json
{
  "bundle": {
    "targets": ["app"],
    "category": "Productivity",
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/macos/icon.icns"
    ],
    "macOS": {
      "minimumSystemVersion": "14.4"
    }
  }
}
```

- `targets` 只放 `app`。`dmg` 打包依赖 Finder 脚本，无界面环境容易失败，需要时手动 `npm run desktop:build -- --bundles dmg`。
- `bundle.icon` 是数组，会整体替换基础配置里的列表，所以这里必须写全，并且不带 `icon.ico`。
- 最低版本取 14.4 的依据：`pdfjs-dist@6.4.299` 的普通构建用了 `Promise.withResolvers`（Safari 17.4 才有），Vite 只降语法不补运行时 API。对 `src/` 做过一次常见新 API 清单的 grep（`toSorted`、`Object.groupBy`、`structuredClone`、`Promise.try` 等），只命中 `Array.prototype.at`（Safari 15.4+），不构成更高要求。这不是完整扫描，施工时若发现别的运行时 API 要求更高，以实测为准。
- 另一条路是改用 pdf.js 的 `legacy` 构建来放宽版本，本轮不做。
- 不要设置 `signingIdentity`、`entitlements`，不做公证（D4）。分发给他人前再另行处理。

### 6.2 macOS 专用图标

现状：`src-tauri/icons/icon.icns` 的图案占满 1024 画布（不透明范围 x 为 0 到 1023，y 为 10 到 1013），没有 macOS 规范的四周留白，Dock 里会比其他应用图标大一圈。

做法：

1. 以 `src-tauri/app-icon.png`（1024×1024）为源，缩放到约 824×824，居中放到 1024×1024 的**透明**画布上，得到 `src-tauri/icons/macos/icon-1024.png`。可用 Swift（CoreGraphics，系统自带）或 ImageMagick。补边后用像素检查确认四个角的 alpha 为 0，不要想当然。
2. 用 `iconutil -c icns` 生成 `src-tauri/icons/macos/icon.icns`（需要 16 到 512 及其 @2x 共 10 张）。
3. 把生成脚本放进 `scripts/desktop/make-macos-icon.sh`（或 `.swift`），头部注明"macOS 适配"，让结果可复现。
4. 不要修改 `src-tauri/icons/icon.icns`、`icon.ico` 以及其他现有图标，它们仍被 Windows 配置引用。
5. 在 `.gitattributes` 末尾加一行 `*.icns binary`。该文件现在被 `* text=auto` 按文本对待，二进制图标有被换行转换损坏的风险。这是唯一一处共享文件改动，对 Windows 无影响。
6. 验收：构建后的 .app 在 Finder 和 Dock 里图标大小与相邻系统应用一致，圆角没有被截断。

## T7 快捷键标识（前端）

按键逻辑本身已经同时接受 `ctrlKey` 和 `metaKey`，**不要改处理函数**，只改显示。

1. 在 T2 新增的 `src/services/desktop/platform.ts` 里加 `modKeyLabel()`：macOS 返回 `⌘`，其他平台返回 `Ctrl`。
2. 需要改的显示位置（行号以 `main@71325f4` 为准）：
   - `src/features/reader/ReaderMoreMenu.tsx:117`：`Ctrl+F`，macOS 显示 `⌘F`。
   - `src/features/reader/ReaderView.tsx:1365`：`title="查找（Ctrl+F）"`，同上。
   - `src/features/projects/Sidebar.tsx:124`：`Ctrl K`，macOS 显示 `⌘K`。
   - `src/features/settings/ProfilePanel.tsx:18-19`：`Ctrl / Cmd + K`、`Ctrl / Cmd + F`，macOS 显示 `⌘ K`、`⌘ F`。
   - 选做：`Alt+←/→`（`ReaderMoreMenu.tsx:94,106`、`ReaderView.tsx:1340,1350`、`ProfilePanel.tsx:22`）在 macOS 显示 `⌥←`、`⌥→`。处理函数用的是 `altKey`，对应 Option 键。
3. 非 macOS 的输出必须与现在逐字一致：`ProfilePanel.test.tsx:81` 断言了 `Ctrl / Cmd + F`。jsdom 的 UA 不含 Macintosh，所以现有测试不用改。新增 macOS 用例即可。
4. 浏览器里在 Mac 上打开页面时也应显示 ⌘，所以判断依据是 `navigator.userAgent`，不是 `isTauri()`。

## T8 文档与验收记录

1. **README.md**（只加不删，Windows 内容保持原样）：
   - 技术栈表格"桌面壳"一行补"macOS：.app / WKWebView"。
   - "环境要求"补 macOS：Xcode Command Line Tools、Rust stable、macOS 14.4+。
   - "构建安装包"补 macOS 命令与产物位置 `src-tauri/target/release/bundle/macos/`。
   - "AI 配置"里 Key 存储位置补"macOS 钥匙串"。
   - "数据与备份"补 macOS 数据位置：`~/Library/WebKit/com.researchworkspace.desktop`（LocalStorage、IndexedDB）和 `~/Library/Application Support/com.researchworkspace.desktop`（偏好文件）。注意 README 现有的"卸载不会删除数据"同样适用。
   - 写明 macOS 的已知限制：开发构建钥匙串授权会重复询问；Overlay 标题栏失焦时拖不动；目前只支持 Apple Silicon，未签名未公证。
2. **验收记录** `docs/macos/acceptance.md`：按下面第 4 节的清单逐项记录"通过 / 未通过 / 未验证"和证据（截图放 `docs/macos/screenshots/`）。**没有实测的项必须写"未验证"，不能写通过。**
3. 不要改动 `docs/Phase*.md`（`.prettierignore` 已声明它们是只读证据）。
4. 文档用 Prettier 格式化，`npm run format:check` 通过。

## 4. 验收清单（需在真机上完成）

构建与自动检查：

- [ ] `npm run check` 通过（类型检查、ESLint、Prettier、全部 vitest）。
- [ ] `cd src-tauri && cargo check` 和 `cargo test` 通过（含钥匙串测试）。
- [ ] `git diff main --stat` 里没有 Windows 专属文件被修改：`credentials.rs` 的 `#[cfg(windows)]` 块、`tauri.conf.json`、`capabilities/default.json`、`icon.ico` 均无改动。（唯一允许的共享文件改动：`main.rs` 的 cfg 拆链、`.gitattributes` 加一行、`Cargo.toml` 加 macOS 依赖、前端的平台分支。）
- [ ] `npm run desktop:prepare` 后 `npm run desktop:build` 能产出 `.app`。

窗口外观（T1、T2）：

- [ ] 窗口四角是系统圆角，有系统阴影，没有右上角的三个自绘按钮。
- [ ] 左上角是原生红黄绿，垂直居中于拖动条，不压住侧栏内容。截图留证。
- [ ] 红色关闭、黄色最小化、绿色进入系统全屏均可用；Option+点绿色可缩放。
- [ ] 全屏下拖动条收起，没有多余空白；退出全屏后恢复。
- [ ] 拖动条能拖动窗口；双击拖动条触发系统缩放行为。
- [ ] 浅色、深色、纯黑三个主题下拖动条底色与页面一致，没有色带。
- [ ] 窗口缩到最小尺寸（960×640）时布局正常。

功能（T3、T4）：

- [ ] 设置页保存 Key 后显示"已配置：保存在 macOS 钥匙串"，重启应用后状态仍为已配置。
- [ ] 钥匙串访问 App 里能看到 `ResearchWorkspace/Provider/<provider>` 条目（开发构建带 `.dev` 后缀）；删除 Key 后条目消失。
- [ ] 前端接口没有任何路径能取回 Key 明文（回归检查，沿用现有 `AiSettingsPanel` 测试）。
- [ ] 四种导出（备份、笔记、阅读报告、BibTeX）都能在 `~/Downloads` 看到文件，中文文件名正确；备份文件可重新导入并通过恢复预览。

生命周期（T5）：

- [ ] 关窗口后进程仍在，点 Dock 图标恢复，页面状态保留。
- [ ] Cmd+Q 退出后 `pgrep -f rw-node.exe` 无输出。
- [ ] 重复从 Finder 启动只会聚焦已有窗口。
- [ ] Cmd+C、Cmd+V、Cmd+A、Cmd+Z 在输入框里可用（默认菜单没被破坏）。

打包与图标（T6）：

- [ ] `.app` 的 `LSMinimumSystemVersion` 是 14.4（`/usr/libexec/PlistBuddy -c "Print :LSMinimumSystemVersion" .../Contents/Info.plist`）。
- [ ] Dock 和 Finder 里图标大小与系统应用一致。
- [ ] 内置 node 仍可执行：`codesign -dv` 能读到，`.app` 内 `rw-node.exe` 有执行位。

阅读器回归（用现有浏览器侧脚本，不是 desktop*.mjs）：

- [ ] 导入一篇 PDF，翻页、缩放、选段高亮、笔记、AI 精读（mock）都正常。
- [ ] 设置页和目录面板的自绘滚动条在 WKWebView 里显示正常（`::-webkit-scrollbar` 在 macOS 默认叠加式滚动条下的观感需要人工看一眼）。
- [ ] 已有 LocalStorage、IndexedDB 数据在新构建里仍可见（验证没有误设 `data_store_identifier`）。

## 5. 明确不做（本轮范围外）

- Intel Mac 与通用二进制（sidecar 的 `rw-node.exe` 目前是 arm64 单架构，manifest 里有记录）。
- 代码签名、公证、`.dmg`、自动更新。分发给他人前需要：Developer ID 签名、hardened runtime，且**保留 node 的 JIT 类 entitlement**（`allow-jit`、`allow-unsigned-executable-memory`、`disable-library-validation`），否则 V8 会崩。内置 node 现有的这些 entitlement 已用 `codesign -d --entitlements -` 核实过。
- 自绘红黄绿、透明窗口、`macos-private-api`、毛玻璃（vibrancy）。
- 改写 `scripts/verify/desktop*.mjs`：它们依赖 PowerShell、Windows 安装路径和 WebView2 远程调试，WKWebView 没有对应物。macOS 靠第 4 节的手工清单。
- 改用 pdf.js legacy 构建。
- Linux。

## 6. 给施工 agent 的注意事项

- **先读后改。** 本文引用的行号以 `main@71325f4` 为准，分支上若已漂移，按函数名和上下文定位。
- **不要凭记忆写 Tauri API。** 本机已有源码：`~/devtools/rust/cargo/registry/src/index.crates.io-*/tauri-2.12.4`、`tao-0.37.1`、`wry-0.57.0`。本文的 API 名称都已对照过，但签名细节（例如 `LogicalPosition` 的泛型、`DownloadEvent` 的字段）以编译通过为准。
- **文档说"预计"的地方都是推断。** 尤其 T4（下载被取消）和 T5（Cmd+Q 是否触发 `RunEvent::Exit`），必须先实测再改，实测结果写进验收记录。
- **遇到与本文冲突的事实，以实测为准，并把差异写进验收记录**，不要静默按本文硬做。
- **不要改动用户数据位置。** 不设置 `data_store_identifier`，不改 bundle identifier（`com.researchworkspace.desktop`），否则会让现有 LocalStorage 与钥匙串条目失联。
- 提交信息末尾带上共同作者行，每个任务（T1 到 T8）独立提交，便于回滚。
