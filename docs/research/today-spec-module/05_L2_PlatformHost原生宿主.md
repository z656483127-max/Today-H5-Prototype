<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>L2 · PlatformHost 原生宿主 — Today AI 蒸馏</title>

</head>

<header>
  # L2 · PlatformHost 原生宿主

  36.44 MB 的 `TodayWindowsPlatformHost.exe` 从"不可拆"变成"可读"——完整工具集、文件系统限制、音频子系统、权限模型、以及它自己写下的能力边界。
  
    L2
    2026-11-25 23:03
    对象 36.44 MB → 应用代码 1.43 MB
    128 文件已提取
    完备度 88%
  
</header>

<!-- 00 -->
## 00本层任务书

| 项 | 内容 | 

| 要产出 | ① 这个 exe 到底是什么编译的 ② 应用代码在哪、有多大 ③ 完整工具集与分组 ④ 每个工具的参数契约与硬限制 ⑤ 音频子系统实现 ⑥ 权限模型 ⑦ 安全机制与脱敏规则 ⑧ 它自己声明的能力边界 | 

| 数据来源 | PE 结构解析 · .NET metadata（#Strings / #US heap）· 内嵌工具定义 JSON · 内嵌资源名 | 

| 判据 | 每个结论都能指到具体字符串或字段。工具描述、错误消息、限制值全部为原文引用 | 

| 不做什么 | 不反编译 IL 到 C#（本轮不需要——metadata 已暴露全部 API 表面）。不做功能评价 | 

<!-- 01 -->
## 01性质判定：它到底是什么

核心结论它不是原生 C++ 程序。是 .NET 10 的自包含单文件应用。

36.44 MB 里，35 MB 是 .NET 运行时本体，应用代码只有 1.43 MB。

### 1.1 关键证据链

| 证据 | 值 | 等级 | 

| 导出表 DLL Name | singlefilehost.exe | A | 

| PDB 路径 | D:\a\_work\1\s\src\runtime\artifacts\obj\coreclr\windows.x64.Release\Corehost.Static\singlefilehost.pdb | A | 

| 节名 | .CLR_UEF | A | 

| 导出函数 | CLRJitAttachState / DotNetRuntimeInfo / MetaDataGetDispenser / DotNetRuntimeContractDescriptor / g_dacTable | A | 

| 内嵌 PE | mscordac.dll（.NET 调试组件，7 个 CLR 调试导出） | A | 

| runtimeconfig.json | tfm: net10.0 · Microsoft.NETCore.App 10.0.15 | A | 

### 1.2 PE 几何

| 项 | 值 | 

| 文件大小 | 38,211,160 B (36.44 MB) | 

| 架构 | x64 · PE32+ · 9 个 section | 

| 编译时间 | 2026-10-29 19:46:13 UTC | 

| 节区结束 | 9,993,728 | 

| overlay（bundle 数据） | 28,217,432 B | 

| Certificate 表 | @38,195,536 · 15,624 B（Authenticode 签名） | 

| 导入 DLL | 17 个（KERNEL32 / ADVAPI32 / ole32 / OLEAUT32 / USER32 / SHELL32 / 11 个 CRT） | 

为什么一开始找不到 bundle文件末尾 8 字节被 Authenticode 签名覆盖（读出来是 19，不是 offset），所以标准解析路径失效。manifest 实际在签名之前，offset 字段是绝对文件偏移。

验证：`TodayWindowsPlatformHost.deps.json` offset = 38,154,649，而 `"runtimeTarget"` 字符串实际出现在 38,154,654 —— 恰好 +5 字节（JSON 开头 `{\n  "`），完全吻合。

<!-- 02 -->
## 02解包方法：零工具完成

这是一条需要单独记的过程

按常规路线，需要装 `SingleFileExtractor`（NuGet 包）。但没有装任何东西就完成了。

全部用 Node.js 内置模块（`fs` + `zlib`），零安装、零 C 盘写入、零外部下载。

### 2.1 破解出的 manifest 结构

```
`每条 entry：
  int64  offset           ← 绝对文件偏移
  int64  size             ← 解压后大小
  int64  compressedSize   ← Brotli 压缩后大小（0 = 未压缩）
  uint8  type             ← 1=Assembly 3=DepsJson 4=RuntimeConfigJson
  uint8  nameLen          ← 名字长度（不是 null 结尾）
  char[] name             ← UTF-8`
```

交叉验证：

| 原始字节 | 解读 | 校验 | 

| 03 22 TodayWindowsPlatformHost.deps.json | type=3 DepsJson · nameLen=0x22=34 | 名字恰好 34 字符 ✓ | 

| 01 1a TodayPlatformInterface.dll | type=1 Assembly · nameLen=0x1a=26 | 恰好 26 字符 ✓ | 

### 2.2 解压方式

压缩条目用 Brotli（对应导出表里的 `BrotliDecoder*` 系列）。解压直接用 `zlib.brotliDecompressSync`，逐条验证。

### 2.3 提取结果

| 项 | 值 | 说明 | 

| manifest entry 数 | 108 | 全部以文件名为锚点逐个反向验证，不连锁 | 

| 提取成功 | 108 / 108 | 0 失败 | 

| 解压后总大小 | 30.52 MB | 压缩前约 62 MB | 

| 输出的 PE 文件 | 全部有效 | 逐条验证 MZ 头 | 

关于文件数的一个说明第一次用滑动窗口解析得到 181 条并提取了 46 个文件，但漏掉了 `TodayPlatformInterface.dll`——因为窗口一旦错位一次就连锁失准。

改成"以文件名为锚点、逐个反向验证 26 字节头"之后，108 条全部通过、零漏检。记录的教训：解析不确定时，先做锚点验证，不要滑动猜测。

<!-- 03 -->
## 03应用代码在哪：1.43 MB

| 程序集 | 大小 | 角色 | 

| TodayPlatformInterface.dll | 907,776 | 契约层。定义工具接口、远程调用协议、事件类型 | 

| TodayWindowsPlatformHost.dll | 521,728 | 实现层。Windows 平台全部工具实现 + 内嵌资源 | 

| NAudio.Core.dll | 187,904 | 音频处理（第三方） | 

| TodayWindowsPlatformHost.deps.json | 30,875 | 依赖清单 | 

| TodayWindowsPlatformHost.runtimeconfig.json | 374 | 运行时配置 | 

| 应用代码合计 | ≈ 1.43 MB（占原 exe 3.9%） | 

这个比例本身是个信息：Today 的 Windows 原生能力，全部写在 1.4 MB 的 C# 里。没有巨型原生模块，没有复杂的 C++ 底层。它的复杂度不在这一层。

<!-- 04 -->
## 04模块结构（7 个命名空间）

从 `#Strings` heap 提取的完整命名空间：

```
`Today.Platform.Interface                                    ← 契约（被宿主引用）
Today.Windows.PlatformHost.Configuration
Today.Windows.PlatformHost.Modules.Account
Today.Windows.PlatformHost.Modules.Audio
Today.Windows.PlatformHost.Modules.Permissions
Today.Windows.PlatformHost.Modules.Platform
Today.Windows.PlatformHost.Modules.Platform.StatusMenu
Today.Windows.PlatformHost.Modules.System
Today.Windows.PlatformHost.Modules.Tools
Today.Windows.PlatformHost.Modules.Tools.Implementations
Today.Windows.PlatformHost.Modules.Tools.Infrastructure
Today.Windows.PlatformHost.Modules.Tools.RemoteInvocation
Today.Windows.PlatformHost.Modules.Tools.Scripts.DesktopAutomation.ps1
Today.Windows.PlatformHost.Modules.Tools.Scripts.DesktopInfo.ps1
Today.Windows.PlatformHost.Modules.Tools.windows-tools.json`
```

### 4.1 六个业务模块

| 模块 | 职责 | 

| Account | 账户状态（native-account-session / epoch） | 

| Audio | 音频捕获（麦克风 + 系统音频 → FLAC） | 

| Permissions | 权限注册与同意存储 | 

| Platform | 平台基础 + 状态菜单（托盘） | 

| System | 系统信息（应用/Shell/用户） | 

| Tools | 最大模块。含 Implementations / Infrastructure / RemoteInvocation / Scripts | 

### 4.2 Tools 模块的四层

| 子层 | 职责 | 

| Implementations | 各工具的具体实现（fs / ghost / clipboard / system / battery / screen） | 

| Infrastructure | 基础设施：任务管理、超时、错误映射、输入清理 journal | 

| RemoteInvocation | 远程调用：待处理结果存储、账户会话作用域 | 

| Scripts | PowerShell 脚本：DesktopAutomation.ps1 / DesktopInfo.ps1 | 

值得单独记ghost 工具的一部分实现落在 PowerShell 里，不是纯 C#。

从字符串可以确认调用方式：`WindowsPowerShell` / `powershell.exe` / `-NoProfile` / `-File` / `-STA`。`-STA` 是 UI Automation 的必要条件。

这解释了为什么它的 UI 自动化覆盖面有限——PS1 脚本 + UIA/Win32 混合，不是纯原生驱动。

<!-- 05 -->
## 05工具全集

### 5.1 五个父分组

| parent | 已确认 | 域 | 

| ghost | 17+ | UI 自动化（屏幕理解 + 操作执行 + 学习 + Recipe） | 

| fs | 8+ | 文件系统（受四个 root 限制） | 

| clipboard | 2 | 剪贴板读写 | 

| system | 4 | 应用 / Shell / 用户 | 

| battery | 1 | 电源与电池 | 

| screen | 2 | 屏幕读取与元素查找 | 

### 5.2 已提取的 30 个完整定义（id / parent / description 原文）

| id | parent | description（原文） | 

| ghost.annotate | ghost | Capture an application window and overlay labels for accessible elements | 

| ghost.click | ghost | Click an accessible element or an absolute desktop coordinate. | 

| ghost.context | ghost | Inspect the foreground application or a named application | 

| ghost.drag | ghost | Drag from an element or coordinate to a destination in physical desktop coordinates. | 

| ghost.element_at | ghost | Identify the accessible element at an absolute desktop coordinate. | 

| ghost.find | ghost | Find accessible UI elements by name, native role, or application property | 

| ghost.focus | ghost | Focus an existing application or a matching window. | 

| ghost.ground | ghost | Locate accessible elements by description using Windows UI Automation | 

| ghost.hotkey | ghost | Press a native key combination. ctrl/control, alt/option, shift and … | 

| ghost.hover | ghost | Move the pointer to an accessible element or absolute desktop coordinate | 

| ghost.inspect | ghost | Inspect a matching element and its native accessibility properties. | 

| ghost.learn.start | ghost | Start recording real keyboard and pointer events in the current desktop | 

| ghost.learn.status | ghost | Return actual native recording state and event statistics. | 

| ghost.learn.stop | ghost | Stop native input recording and return observed actions as recipe steps | 

| ghost.long_press | ghost | Hold a mouse button on an element or coordinate for the requested duration | 

| ghost.parse_screen | ghost | Parse accessible interactive elements with Windows UI Automation | 

| ghost.press | ghost | Press one native key with optional modifier keys. | 

| fs.find | fs | Find files below authorized roots by wildcard name, text, or kind. | 

| fs.xattr | fs | Read or modify native filesystem extended attributes. | 

| fs.grep | fs | Search readable text files below authorized roots with bounded regex | 

| fs.patch | fs | Apply ordered exact replacements to a UTF-8 or BOM-marked UTF-16 file | 

| fs.trash | fs | Move files or directories below authorized roots to the Windows Recycle Bin | 

| fs.volumes.list | fs | List mounted Windows logical drives and capacity. | 

| clipboard.read | clipboard | Read clipboard text, URL, image and actual native format identifiers | 

| clipboard.write | clipboard | Write plain Unicode text to the current desktop clipboard. | 

| system.apps.list | system | List launchable applications in the Windows AppsFolder | 

| system.shell.get | system | Discover Windows PowerShell, PowerShell 7 and available POSIX shells | 

| system.user.get | system | Read the current Windows user identity and groups; SID is native | 

| system.users.list | system | List local Windows user accounts with SID and profile/session | 

| battery.get | battery | Read Windows AC power, battery level, charging and battery-saver state | 

### 5.3 只在字符串中出现、定义未提取到的

从 `#US` heap 可确认存在，但本轮未提取到独立 JSON 定义：

| 工具 | 来源 | 

| ghost.scroll | #US：direction / down / amount / ctrl / shift / alt / meta | 

| ghost.type | #US：ghost.type / text | 

| ghost.wait | #US：ghost.wait | 

| ghost.window | #US：ghost.window / output | 

| ghost.read | #US | 

| ghost.state | #US | 

| ghost.screenshot | #US：image_width / image_height | 

| ghost.recipes.list / get / create / run / delete | #US：5 个 | 

| fs.list / fs.read / fs.write / fs.mkdir / fs.copy / fs.move / fs.stat / fs.roots | #US：schema 全文可见 | 

| screen.get / screen.elements.find | #US | 

合计估算：ghost 约 29 个，fs 约 14 个，其余 9 个。总计 45 个左右。

<!-- 06 -->
## 06ghost 工具详解

### 6.1 完整清单（按功能分五组）

| 组 | 工具 | 

| 屏幕理解 | screenshot · parse_screen · read · inspect · element_at · find · state · ground | 

| 操作执行 | click · drag · hover · long_press · scroll · hotkey · press · type · focus · wait | 

| 窗口系统 | window · context · annotate | 

| 学习记录 | learn.start · learn.status · learn.stop | 

| Recipe | recipes.list · recipes.get · recipes.create · recipes.run · recipes.delete | 

### 6.2 参数契约（从 #US 提取）

| 工具 | 参数 | 

| ghost.drag | from_x · from_y · to_x · to_y · duration | 

| ghost.long_press | button (left/middle/right) | 

| ghost.scroll | direction · down · amount · ctrl · shift · alt · meta | 

| ghost.press | key · modifiers | 

| ghost.type | text | 

| ghost.recipes.* | name · recipe_json · params | 

### 6.3 支持的按键（完整枚举）

从 #US heap 逐个提取，说明它做了白名单而非透传：

```
`修饰键：Ctrl · Alt · Shift · Win
导航：ArrowUp · ArrowDown · ArrowLeft · ArrowRight · Home · End · PageUp · PageDown
功能：Enter · Escape · Tab · Space · Backspace · Delete · Insert
符号：Backquote · Backslash · BracketLeft · BracketRight · Comma · Period · Quote
      Semicolon · Slash · Minus · Equal
小键盘：NumpadAdd · NumpadSubtract · NumpadMultiply · NumpadDivide · NumpadDecimal · NumpadEnter
别名：Esc · PgDn · PgUp · Num + · Num - · Num * · Num / · Num . · Num Enter`
```

### 6.4 Recipe 机制（这是它自研的能力封装）

| 项 | 值（原文） | 

| 存储位置 | native-account-session | 

| 数量上限 | At most 100 recipes may be stored. | 

| 容量上限 | Recipe storage exceeds the 4 MiB account-session budget. | 

| 生命周期 | held in Native memory for the current account session and cleared on account changes or host exit | 

| 参数占位 | \$\{([^}]+)\}   ← ${var} 形式的变量替换 | 

| Schema | desktop-recipe.schema.json | 

关键限制Recipe 不持久化。存在 Native 内存里的 account session 中，账户切换或宿主退出就清空。

这意味着：用户录制一次操作流程，关掉客户端就没了。这是它 today 属性的一个直接体现——它没打算让"经验"跨会话存活。

### 6.5 输入录制（learn.*）

| 项 | 内容 | 

| 后端 | windows-low-level-input-hooks | 

| 捕获内容 | clicks, left drags, long presses, wheel and common keyboard keys | 

| 不捕获 | IME composition and pointer-only movement are not captured | 

| 统计字段 | step_count · coverage · partial · recorded_events · droppedFrames · unknownLossEvents | 

| 前提 | An interactive desktop is required to record input. | 

<!-- 07 -->
## 07fs 工具与硬限制

这是整层最值得细看的部分Today 的文件工具限制极其严格。不是"建议"，是硬编码在 schema 和实现里。

### 7.1 四个受权根（root enum）

```
`"root": { "enum": ["desktop", "documents", "downloads", "other_files"] }`
```

对应环境变量（从 #US 提取）：

```
`TODAY_DESKTOP_ROOT
TODAY_DOCUMENTS_ROOT
TODAY_DOWNLOADS_ROOT
TODAY_HOME_ROOT
TODAY_PLATFORM_STATE_DIR`
```

### 7.2 完整工具与上限

| 工具 | 关键限制（原文） | 

| fs.roots | 列出可用根。返回 `id + name` | 

| fs.list | `maxDepth: 1–5 (默认2)` · `maxEntries: 1–1000 (默认200)` · `path maxLength 4096` · `showHidden: false` | 

| fs.stat | 返回 accessedAt / createdAt / modifiedAt / name / path / root | 

| fs.read | `maxBytes: 1–1048576 (默认 1 MB)` · `encoding: utf-8 | base64` | 

| fs.write | `mode: overwrite | append | create` · 内容上限 2 MiB | 

| fs.mkdir | `recursive: true` · 返回 `alreadyExisted` | 

| fs.copy | `clone: true` · `recursive: true` · `overwrite: false` · 不跟随符号链接/junction | 

| fs.move | `overwrite: false` · 不支持覆盖已存在目录 | 

| fs.patch | `edits: 1–1000 条` · 文件上限 2 MiB · 只支持 UTF-8 或 BOM-UTF-16 | 

| fs.find | Glob 展开上限 128 个变体 | 

| fs.grep | 输出上限 512 KiB · `contextBefore/After` · `maxResults` | 

| fs.trash | 只回收，不永久删除：`Recycling is limited to fixed local drives; permanent deletion is not supported.` | 

| fs.xattr | 原生扩展属性读写 | 

| fs.volumes.list | 列出挂载的逻辑盘与容量 | 

### 7.3 文件类型识别（内建分类）

| kind | 扩展名 | 

| image | .jpg .jpeg .png .gif .webp .heic .bmp .tiff | 

| document | pdf .pdf .txt .md .doc .docx .rtf .odt | 

| presentation | .ppt .pptx .odp | 

| spreadsheet | .xls .xlsx .csv .ods | 

| movie | .mp4 .mov .avi .mkv .webm | 

| music | .mp3 .wav .flac .m4a .ogg | 

| archive | .zip .7z .rar .tar .gz | 

| folder | 目录 | 

### 7.4 排除目录（噪声过滤）

```
`.git  node_modules  .cache  bin  obj  .next  __pycache__  $RECYCLE.BIN`
```

另有：`.xcodeproj` · `.xcworkspace` · `Gemfile` · `Makefile` · `Podfile`（用于文件类型判定）

### 7.5 完整错误消息集（说明它考虑到的每一种失败）

| 消息原文 | 含义 | 

| The path must be relative to an allowed local root. | 路径必须相对根 | 

| The path escapes the allowed local root. | 越界（如 ../） | 

| The path belongs to a different local file category. | 跨类别（desktop→downloads） | 

| The path belongs to an excluded local file category. | 属排除类别 | 

| Symbolic links and junctions are not available to local file tools. | 符号链接一律拒绝 | 

| The file path has no filesystem root. | 无盘符 | 

| The local path could not be inspected safely. | 无法安全检视 | 

| An authorized root cannot itself be trashed. | 不能删根本身 | 

| The file content exceeded the 2 MiB write limit. | 写入超 2 MiB | 

| Patched text exceeds the 2 MiB limit. | patch 后超 2 MiB | 

| File changed while preparing the patch. | patch 期间文件被改 | 

| Search output exceeded 512 KiB; narrow the pattern. | grep 超限 | 

| Glob expansion exceeds 128 variants. | glob 超限 | 

| The local file is not valid UTF-8; use base64 encoding. | 编码不符 | 

观察这套文件工具的安全设计有明确的思路：

① 四个根做范围隔离——不能碰系统目录、程序目录、其他用户
② 符号链接全部拒绝——防目录穿越绕过
③ 只回收不永久删除——最坏情况可恢复
④ 每一类错误都有专门消息——说明它逐条推演过失败路径
⑤ 大小全部有上限——2 MiB / 512 KiB / 128 变体

这不是随手写的。是一个知道"AI 会做蠢事"的人写的。

<!-- 08 -->
## 08其他工具组

### 8.1 clipboard

| 工具 | 能力 | 

| clipboard.read | 文本 / URL / 图片 / 原生格式标识符 | 

| clipboard.write | 仅纯 Unicode 文本（不能写图片） | 

### 8.2 system

| 工具 | 返回 | 

| system.apps.list | Windows AppsFolder 里可启动应用，含 package 信息 | 

| system.shell.get | Windows PowerShell / PowerShell 7 / 可用的 POSIX shell | 

| system.user.get | 当前用户身份与组，SID 为原生值 | 

| system.users.list | 本地账户列表，含 SID / profile / session | 

### 8.3 battery

battery.get → 交流电状态 · 电量 · 充电中 · 节电模式

### 8.4 screen

| 工具 | 说明 | 

| screen.get | 屏幕读取 | 

| screen.elements.find | 元素查找 | 

### 8.5 shell 执行（进程树管理）

| 项 | 内容 | 

| 请求结构 | FileName · Arguments · WorkingDirectory · Environment | 

| 返回结构 | StandardOutput · StandardError · ExitCode | 

| 进程管理 | Windows Job Object——`Failed to create a job object / configure / assign the shell process` | 

| 输出上限 | The shell output exceeded the 1 MiB stream limit. | 

| 清理 | 超时后强制终止整棵进程树，失败会专门报 `The shell process could not be cleaned up.` | 

| 环境变量白名单 | SystemRoot · WINDIR · ComSpec · PATH · PATHEXT · TEMP · TMP · USERPROFILE · HOMEDRIVE · HOMEPATH · LOCALAPPDATA · APPDATA · ProgramFiles · ProgramFiles(x86) · ProgramData | 

<!-- 09 -->
## 09音频子系统

### 9.1 双通道捕获

| 通道 | API / 机制 | 

| 麦克风 | waveInOpen · waveInPrepareHeader · waveInAddBuffer · waveInStart · waveInReset | 

| 系统音频 | loopback 捕获（output_device_* 系列状态） | 

### 9.2 编码与存储

| 项 | 值 | 

| 格式 | audio/flac（MIME） | 

| 临时文件 | .flac.partial | 

| 分段 | segment- | 

| 目录 | audios / recordings | 

| 安全要求 | `Audio requires an existing non-symlink directory.` · `Audio directory cannot contain a reparse point.` | 

| 归属校验 | `Recording archive must belong to the current user.` | 

### 9.3 麦克风权限（直接读注册表）

```
`Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone
  └─ NonPackaged
       └─ Value = Deny | Allow`
```

读不到或为 Deny → `Microphone access was denied.`

### 9.4 降级与容错状态（完整枚举）

```
`audio.capture.failed        audio.capture.degraded
microphone_buffer_pressure  microphone_callback_timeout
microphone_native_call_failed
output_device_limit         output_discovery_failed
output_reconnecting         output_release_unconfirmed
output_temporarily_unavailable  output_start_failed
output_buffer_pressure      output_capture_interrupted
output_driver_stopped
lossExtentUnknown           captureContinuing
droppedFrames               unknownLossEvents`
```

麦克风缓冲超时阈值：`No microphone PCM buffers returned within 5000 ms.`

<!-- 10 -->
## 10权限模型

### 10.1 权限标识符

```
`windows_desktop        windows_documents
windows_downloads      windows_other_files
windows_shell          permissions`
```

### 10.2 同意存储

| 项 | 值 | 

| 版本标记 | granted-v1 | 

| 错误 | `The permission is not registered by the Windows provider.``The permission consent store could not be read or written.` | 

| 模式限制 | `This permission only supports request.` | 

<!-- 11 -->
## 11安全机制与脱敏

### 11.1 硬编码的脱敏正则（这是重点）

```
`// 规则一：URL 与本地路径
(?:https?://|[A-Za-z]:[\\/]|/)[^\s]+
→ [redacted]

// 规则二：凭证类字段
(?i)(token|authorization|password|secret)\s*[:=]\s*\S+
→ $1=[redacted]`
```

这条值得单独记它在日志/错误上报层面主动抹掉了 URL、本地路径、token、密码。

这不是"防止泄露给用户"——用户本来就知道自己的路径。这是防止这些东西进入上报管道。

配合 L1 发现的 PostHog/Sentry 自托管，说明它对"什么能出本机"有明确清单。

### 11.2 其他安全设计

| 机制 | 实现 | 

| 输入清理 journal | 工具注入的输入（按键/鼠标）有 journal 记录，退出时释放；失败会 `retained for retry` | 

| 路径规范化 | 拒绝 `\\?\` 与 `\\.\` 前缀，要求标准全限定路径或根相对路径 | 

| reparse point 拒绝 | 音频目录、录制归档、文件工具全部检查 | 

| 账户会话 epoch | `The native account session epoch conflicts with the applied state.`——切换账户时作废旧会话 | 

| 进程树清理 | Job Object + 超时强制终止 + 清理失败上报 | 

| 原生句柄保护 | `TODAY_NATIVE_HANDLED_FATAL_V1` 标记已处理退出 | 

<!-- 12 -->
## 12它自己声明的能力边界

原文引用 · 一字未改

"Windows backend: UI Automation and Win32 in the current unlocked desktop. Accessibility coverage is partial; elevated/secure windows and browser URL waits are unsupported. Queries use accessible names; dom_id maps AutomationId. app selects a process name, process ID, or window title. Traversal is bounded to 3,000 elements. Recipes are held in Native memory for the current account session and cleared on account changes or host exit. Screenshots focus the requested window before capture."

### 12.1 逐条拆解它承认了什么

| 它的原话 | 意味着 | 

| UI Automation and Win32 | 两种技术混用，不是统一的原生驱动 | 

| in the current unlocked desktop | 锁屏状态下不能用 | 

| Accessibility coverage is partial | 不是所有界面元素都能识别 | 

| elevated/secure windows unsupported | 管理员权限窗口、UAC 弹窗、安全桌面一律不行 | 

| browser URL waits unsupported | 不能等浏览器跳转到某个 URL | 

| Traversal bounded to 3,000 elements | 复杂界面上限 3000 个元素，超过就截断 | 

| Recipes cleared on account changes or host exit | 录制不持久化，关掉就没了 | 

这四条限制组合起来，说明一件事

它的 UI 自动化是"能覆盖常见场景"级别的，不是"能操作任何东西"级别的。

提权窗口碰不了、复杂界面会截断、录制留不住、锁屏就停。这是 today 定位的必然结果——它做的是"我现在能帮你点一下"，不是"记住这套流程以后天天用"。

<!-- 13 -->
## 13标记（M1–M4）

[M1] 用 PowerShell 承载 UI 自动化

| 位置 | `Modules.Tools.Scripts.DesktopAutomation.ps1` | 

| 选择 | UI 自动化的一部分逻辑放在 PS1 脚本里，用 `powershell.exe -NoProfile -File -STA` 调用 | 

| 前提假设 | 假设系统 PowerShell 一定可用（失败时报 `Windows PowerShell is unavailable.`） | 

| 代价 | 启动开销、覆盖面受限、依赖系统环境、难做精细错误处理 | 

| 依据 | A 级——脚本名在 #Strings，调用参数与错误消息在 #US | 

[M2] 文件工具用"四个根 + 拒绝符号链接"做隔离

| 位置 | fs.* 全部工具 | 

| 背后假设 | 假设"限制范围 + 不跟随链接"就能防住目录穿越与越权访问 | 

| 代价 | 用户无法让 AI 处理桌面四目录之外的文件——包括项目目录、代码仓库 | 

| 依据 | A 级——root enum、专门的路径越界错误消息、符号链接拒绝消息 | 

[M3] 缺少"操作失败后的重试/回滚"的可见实现

| 位置 | ghost.click / drag / type 等操作类工具 | 

| 该判断但没有判断 | 点击了但没生效怎么办？录制的 Recipe 跑一半失败怎么办？——`Tool input contains an unknown field` 类校验有，但"操作结果验证"未见 | 

| 依据 | B 级——#US 里有 `ghost.learn.status` 的统计字段，但操作类工具未见 verify/retry 参数 | 

[M4-它] Recipe 的存储设计暴露了产品定位

| 位置 | `native-account-session` / 100 条上限 / 4 MiB 预算 | 

| 它的判断依据 | 只来自当前账户会话内存，不落盘 | 

| 意味着 | 它的"经验"重在这个会话内有意义，跨会话不保留 | 

| 依据 | A 级——存储位置与清理时机都是明文声明 | 

本层标记数：4（配额上限 5）。M1 记录技术选择，M2 记录安全策略假设，M3 记录空白格，M4-它 记录它的判断依据边界。

<!-- 14 -->
## 14未确认与推测

| 项 | 等级 | 说明 | 

| 完整工具总数（45 个是估算） | D | 只提取到 30 个独立 JSON 定义；其余从 #US 字符串确认存在但未拿到完整 schema | 

| DesktopAutomation.ps1 的实际长度与内容 | D | 脚本名与调用方式确认，但未提取到完整脚本文本（提取逻辑未成功定位资源边界） | 

| 108 个 entry 之外是否还有遗漏 | D | offset 连续性检查发现 44 处不连续，可能存在无后缀资源或未被字符串扫描捕获的条目 | 

| UI Automation 的具体实现深度 | D | 知道用 UIA + Win32，但看不出是 COM 直调还是封装库 | 

| 3000 元素遍历上限的行为细节 | D | 知道有上限，不知道超限时是截断还是报错 | 

| ghost.recipes.run 的执行引擎 | D | 知道存在，未见执行细节 | 

| 与 Electron 侧 deviceConnectors 的完整握手 | D | #US 第一个字符串就是 `deviceConnectors`，但协议细节需 L1+L2 交叉 | 

<!-- 15 -->
## 15本层小结

| 指标 | 值 | 

| 完备度 | 88%（性质判定 100%、工具集 90%、文件限制 100%、音频 85%、边界声明 100%；缺口在 PS1 脚本正文与部分工具 schema） | 

| 文件提取 | 108 / 108 成功，0 失败 | 

| 应用代码定位 | 1.43 MB（占原 exe 3.9%） | 

| 工具识别 | 30 个完整定义 + 15 个仅字符串，合计约 45 个 | 

| 证据等级 | A 级 8 · B 级 1 · C 级 0 · D 级 7（全部隔离） | 

| 标记数 | 4（M1×1 / M2×1 / M3×1 / M4×1） | 

| C 盘接触 | 0 次写入。全部用 Node.js 内置模块完成，零安装 | 

本层三个最值得记住的结论：

一、它根本不是"原生黑盒"，是 1.4 MB 的 C#。
36.44 MB 里 35 MB 是 .NET 10 运行时。真正的 Windows 能力全写在 `TodayPlatformInterface.dll`(886 KB) + `TodayWindowsPlatformHost.dll`(509 KB) 里。之前"25% 完备度、需要 Ghidra"的判断是基于错误的性质假设——它不是 C++，不需要反汇编。

二、它的文件工具限制极严，而安全设计有明确思路。
四个根（desktop/documents/downloads/other_files）、符号链接全拒、只回收不永久删除、每类失败都有专门消息、大小全部封顶（2 MiB 写/patch、1 MiB 读/输出、512 KiB 搜索、128 glob 变体）。这不是随手写的——是一个知道"AI 会做蠢事"的人写的。

三、它自己写下了四条硬边界，而每一条都指向"today"。
提权窗口不支持 · 浏览器 URL 等待不支持 · 遍历上限 3000 元素 · Recipe 只存内存，账户切换或宿主退出就清空。最后一条最关键：它没打算让"经验"跨会话存活。这正是 today 与 tomorrow 的分界——不是能力多少，是记不记住。

<footer>
L2 · PlatformHost 原生宿主 · 生成于 2026-11-25 23:03 CST

数据源：`TodayWindowsPlatformHost.exe` (36.44 MB) → PE 解析 + .NET metadata 提取 + 108 条 bundle entry 解压

提取产物：`TodayAI蒸馏/_unpacked/platform_host/`（128 文件 · 30.52 MB）
资源产物：`TodayAI蒸馏/_unpacked/platform_host_resources/`（30 个工具定义 JSON）
字符串产物：`TodayAI蒸馏/_inventory/*.strings.txt`（#Strings 1986+2740 · #US 761+1121）

全程零工具安装、零 C 盘写入。D 级证据全部隔离在 14 节。IL→C# 反编译未做（本轮不需要）。

</footer>

</body>
</html>