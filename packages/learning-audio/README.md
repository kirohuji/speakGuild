# iOS 原生听力播放器

本地 Capacitor 8 插件，iOS 已接到原有「练听力」界面，保持原布局、样式、设置与交互。设计和真机验收清单见 [重建设计](../../docs/iOS原生听力队列播放器重建设计.md)。

2026-12-01 最新快速修复 `local-file-v2-20261201`：直接播放编辑组合及改用系统自动发布后，真机仍反馈暂停时进度大幅跳动。本版进一步移除实时编辑组合：把单词、静音、例句及有限重复在准备阶段导出成单条本地 M4A，读取成品的真实时长，AVPlayer 只播放这个文件。此变更用于排除多轨／变速编辑时间轴这一变量，尚未证实是真机闪动的唯一根因。按用户要求跳过本次测试，仅检查编译；下方 96 项断言是前一版结果，不能当作本版验收。

## 开发运行

在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm --filter @manyu/frontend build
pnpm --filter @manyu/frontend exec cap sync ios
pnpm --filter @manyu/frontend exec cap open ios
```

在 Xcode 的 `ManYuDing` scheme 中选择 iPhone 安装运行。登录后从学习本单词列表点击「练听力」，打开原来的沉浸式弹层，后台使用新原生插件。首次准备后保持暂停；原生已有会话则直接接续状态。学习本数据来自本地 repository，先完成正常内容同步或学习包下载。

正常入口保持开启，不依赖开发开关；此前的 `/#/learning/audio?notebookId=学习本ID` 链接也会返回原弹层。独立调试页 `/#/dev/learning-audio` 保留手动载入与原生快照，生产构建仅在 `VITE_ENABLE_NATIVE_LEARNING_AUDIO_DEV=true` 时开放；账号页未新增入口。当前协议为 2，需要安装更新后的原生 App，OTA 无法安装 Swift 代码。旧原生包会提示更新，iOS 不静默回退旧引擎。

原界面通过 `native-immersive-engine.ts` 适配：完整清单、选词、播放暂停、1／2／3 次及无限重复、停顿、口音、例句开关、自动下一词、列表循环与睡眠均由原生承担。点击任意例句也在原生试听，完成后回到保留的主组合与位置；没有 JS 完成接力。原界面 400 处 JSX 标签、样式及文案已核对不变。

## 代码分工

| 文件 | 职责 |
|---|---|
| `ios/Sources/LearningAudioPlugin/LearningAudioPlugin.swift` | Capacitor 协议与命令桥接 |
| `ios/Sources/LearningAudioPlugin/LearningPlaybackSession.swift` | AVQueuePlayer、播放意图、MPNowPlayingSession 自动时钟、遥控、书签和系统事件 |
| `Core/Sources/LearningAudioCore/PreparedItemBuilder.swift` | 单轨组合后导出本地 M4A；6 个配方的 LRU；媒体项持有文件直到释放 |
| `Core/Sources/LearningAudioCore/AudioAssetProvider.swift` | 本地文件、ZIP 按条提取、SHA、完成记录和文件占用；不包含网络传输 |
| `src/definitions.ts` | 跨桥的清单、设置、命令和快照类型 |

语速写入组合中的语音区间，真实静音不缩放，播放器以 1 倍播放整个组合。word、example、gap 只有区间标记，暂停、恢复和定位共用同一套 AVPlayer 操作。修改设置只清除未来项；重听会立即按新设置重建当前词。

iOS 16+ 仍用 `MPNowPlayingSession` 接管遥控与系统卡，但关闭自动发布。唯一时钟是 `AVPlayer.currentTime`：play／pause／seek 边界立即发布；播放中约每秒把同一时钟写给系统（不是两套时钟对齐）。锁屏遥控在主线程同步跑完该时钟上的 pause／play 后再返回成功。主播放器和系统 session 进程内长期复用。

队列项结束后保持在原生播放器中，由唯一的原生完成处理推进下一项；没有后续项时保留结束进度。切词准备期间保留旧项，目标组合构建完成才替换，旧资源租约也在替换后释放，避免边界上出现空窗。

当前构建能力日志为 `build=local-file-v2-player-anchored-20261202k nowPlaying=playerAnchored`。锁屏 elapsed 取自 AVPlayer（约 10Hz 重锚定）。`desiredPlaying` 时绝不发 `playbackRate=0`（避免锁屏显示暂停并回灌 remote pause）；灭屏过渡窗内拒绝伪 pause（`.commandFailed`，不再延迟 success 造成一边播一边显示暂停）。去掉 Capgo 进后台 `endSession`；AppDelegate 不用 `mixWithOthers`；例句试听不换 Now Playing session 播放器。必须通过 Xcode 重新构建运行。

M4A 只按附近队列和试听需求生成，保留 6 个配方缓存；排队或仍在播放器中的文件由媒体项额外持有，释放后删除，不能在 LRU 淘汰时删掉正在播放的文件。缓存身份包含词条、设置、所用源文件及其修改时间／大小。切词取消会取消导出，进程重启清理未完成的派生文件。代价是首次播放与新配方需要一次本地编码，尚未测量真机耗时。

完整清单通过 Documents 下的 JSON 文件传入。队列最多保留 3 个组合，播放时额外预取后续 12 条的文件，不构建一万个播放器。前端以原生 `engineId / sessionId / seq / runId` 接收整份快照，回到前台只刷新快照。

离线链路为：SQLite 学习本与已安装内容 → 每页 100 条导出清单 → `Filesystem` 的 `Directory.Data`（iOS Documents）→ 原生读取已有文件／完成记录／保留 ZIP 中的指定条目 → SHA 校验并写入共享 `offline-assets` → 准备阶段导出单条本地 M4A → AVQueuePlayer。只传相对文件路径，不传 base64，不通过 WebView 的文件代理播放，不请求 HTTP 音频。ZIP 首次用到时才提取所需条目，重用一个打开的包句柄；没有本地音频或离线包时明确报错，下载仍由现有学习包模块完成。

清单里的 `asset://` 和历史远程 URL 只用于关联本地索引。新清单不含 `remoteURL`，两个旧协议网络开关固定为 false；新原生 provider 已删除 URLSession 和网络恢复监听，即使读到历史网络描述也只查本地。开发页面使用局域网热加载与音频来源无关；正常打包使用 App 内置页面资源。

2026-12-01 修复启动失败：此前清单导出请求 `limit: 500`，真实 SQLite 上限为 100，会在播放前抛出 `Page limit must be an integer from 1 to 100`。导出及 repository 的全量读取均改为 100；新增真实 SQLite＋repository＋已安装内容补齐的 505 条跨页测试，防止只模拟 repository 漏掉存储约束。命令／清单 ID 也使用兼容的 `createId`，错误提示和 `[MANYU_LEARNING_AUDIO] failure` 日志保留实际阶段、错误码和原因。

## 自动化验证

```sh
pnpm --filter @manyu/learning-audio typecheck
pnpm --filter @manyu/learning-audio test:native
pnpm --filter @manyu/learning-audio test:ios-session
pnpm --filter @manyu/frontend typecheck
pnpm --filter @manyu/frontend exec vitest run src/features/learning/audio/__tests__
```

`test:native` 在 macOS 验证真实 AVComposition 时间轴、AVAssetReader 渲染后的声音与静音、变速保持音高、AVPlayer 暂停恢复、ZIP 单条提取、缓存修复与租约。播放测试需要可用的系统媒体服务和保持唤醒的宿主机。

`test:ios-session` 需要 Xcode 和可启动的 iPhone 模拟器。它临时编译一个只使用真实会话代码的 UIKit 测试 App，静音素材不会发声，不依赖 WebView、JS 或旧插件。覆盖首次暂停信息、三个区间暂停恢复、真实系统媒体信息的逐次采样、零次手工时钟写入、系统 session 生命周期、书签与延后设置、命令去重、快速切词、自动下一词、队尾和释放资源。测试结果另写入测试 App 的 Documents/test-result.json，避免把控制台输出缺失误判为业务断言结果。可指定设备：

```sh
python3 packages/learning-audio/tools/test-ios-session.py --device 模拟器UDID
```

完成模拟器和构建验证不代表锁屏体验已验收。入口恢复后仍需在 iPhone 检查冷启动未播放卡片、系统进度、真实词句 MP3/M4A、耳机和中断、ZIP 飞行模式锁屏连播 60 分钟，以及 WebView 重建。

2026-12-01 离线与暂停修复验证：前端适配、真实 SQLite 分页、清单、快照、完成记录、兼容链接及学习本回归共 45 项测试通过；Core 10 项测试通过；iPhone 15 Pro / iOS 17.5 独立原生会话程序 96 项断言通过。系统卡验证在三个区间的暂停后分别连续采样 16 次，检查 elapsed、duration、rate、内容标识、媒体项及重复暂停；全流程的手工时钟写入次数为 0，并验证跨学习本、停止重开均复用同一个系统 session。另覆盖仅有本地 ZIP 时按需提取、暂停只准备附近 3 项、远处选词再提取、实际播放、释放包占用，以及缺少本地音频时明确失败。媒体测试使用生成的 WAV，实际生产音频与真机锁屏画面仍需验收。原界面的 400 处 JSX 标签、样式和文案与原始代码一致。

前端及插件类型检查、前端构建与完整 iOS App 模拟器编译均通过。插件已在此前 `cap sync ios` 中注册，本次页面资源通过 `cap copy ios` 更新，保留现有开发热加载配置。

原界面适配另验证了万条清单与远处原生切词同步、准备期间暂停、设置映射、原生试听、WebView 重连、关闭释放，以及旧链接返回原弹层时保持原生播放不中断。

此前恢复界面时执行原播放器及新插件前端回归，共 64 项，63 项通过。原有 `immersive-silence.test.ts` 有 1 项既有断言不一致：实现的静音 ID 包含 `r1`，测试期望未包含；该静音实现与测试均与 HEAD 一致。iOS 新内核不使用该旧静音路径。

## 本版未接入

统计 outbox、睡眠期限跨进程恢复仍待实现。学习包下载复用现有模块，播放器不新增下载器。其他音频场景及其他平台继续使用原来的资源门面和插件。
