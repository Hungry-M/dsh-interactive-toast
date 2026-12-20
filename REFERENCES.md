# 设计参考与来源

DSH Interactive Toast 以独立仓库开发，按 DeepSeek Harness 的公开接口和 Windows API 重写通知链路。以下项目为设计参考，无需一并安装。表中链接指向核对说明时的仓库快照。

## 四款 DSH 插件

| 项目与版本 | 采用的设计 | 本仓库的实现 |
| --- | --- | --- |
| [Jae1010 / dsh-session-toast-notification 1.1.12](https://github.com/Jae1010/dsh-session-toast-notification/tree/53fe401608cac43cd3903fe52e820701097170ce) | 按会话静音、通知内授权、托盘查漏 | `client.js` 读取 DSH 当前请求，`lib/content.js` 生成审批按钮。独立托盘悬停预览至多两个标题，右键查看分组列表。 |
| [KeS1Ke / @kesike/reminder-dsh 0.2.7](https://github.com/KeS1Ke/reminder-dsh/blob/44cda188a963921f02baaf3dc8a4e182fabfbebe/README.zh-CN.md) | 完成后直接续聊、Windows 原生激活、可独立使用角标 | `native/Activation.cs` 接收按钮和文字，`lib/coordinator.js` 核对通知与会话。完成预览只取末条助手消息的开头。 |
| [game25011 / dsh-notify-lite 0.6.1](https://github.com/game25011/dsh-notify-lite/tree/04c595c55e98a27a40a6c42666547ba26fa4cab4) | 主会话去重、前台避让、连续目标合并、通知倒计时 | `lib/coordinator.js` 合并未读与待办，`native/Bridge.cs` 在开启自动清除时更新原生进度条。 |
| [ahian-lee / @ahian-lee/dsh-attention-notifier 0.5.1](https://github.com/ahian-lee/dsh-attention-notifier/tree/ed38d802a9253bff8c233e2bad08dc409691cc86) | 完成和等待操作使用不同声音、任务栏闪烁与数字角标 | `scripts/tones.js` 合成两段原创 WAV，`native/Shell.cs` 用 FlashWindowEx 请求闪烁，主图标优先使用高清角标。 |

## Codex 桌面端行为

[OpenAI 桌面通知与活动视图](https://learn.chatgpt.com/docs/notifications?surface=app)介绍了每轮完成、等待权限、等待回答三类开关，以及 Windows 的 Ctrl+Alt+U。下列对照说明记录了本项目设计时参考的交互行为。

- **事件和输入分开理解。** 一轮完成可以同时显示正文、支持点击返回和输入下一条消息。权限请求可用按钮决定。需要用户回答时，点提醒回到会话作答。按交互看，有阅读、按钮选择、文本输入与点按跳转，几种形式可以组合。
- **普通完成通知使用末条助手消息。** 常规路径读取 `lastAgentMessage`，特定结果就绪、定时任务等路径可有专用文案或摘要，无正文时也有通用文案。横幅可见的字数受系统布局影响。DSH Interactive Toast 在本地清理常见 Markdown 后，默认把可用正文交给系统排版。传输过长时按转义后的 XML 大小缩减，预算设为 5000 字节。160 字仅用于可选的固定长度模式。
- **应用内与系统表面。** 活动中心、托盘菜单和角标各有自己的显示位置。DSH 的标准授权请求只提供本次允许和拒绝两种答复。需要审阅计划或决定持久权限时，插件打开原会话。
- **声音。** 本项目的两段内置提示音为 48 kHz、16 位、双声道 PCM WAV，由本项目的合成器生成。仓库不含 Codex 的音频、图标或程序文件。

## 问题、权限和快捷键

- [Windows 横幅文本布局](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-content?tabs=appsdk)及[通知 XML 大小](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-headers)。Codex 桌面端的普通完成通知的处理路径包括清理 Markdown 和合并空白，随后将正文交给 Electron。用户可见的截断位置由布局决定。
- [Codex 的同步提问工具](https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/tools/handlers/request_user_input_spec.rs)要求非空选项并支持补充自由输入。桌面异步问题卡可接收纯文本。普通完成通知中的 Reply 发送下一条聊天消息。命令和文件改动请求可显示本次允许、本会话允许或拒绝，范围权限和提问通知点击后回会话。
- [DSH 提问工具](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/interaction/tool-ask-user/README.zh.md)与[问题协议](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/interaction/user-questions/README.zh.md)允许无选项、单选、多选和多题。这些问题均在原会话内作答。结构化权限请求仍按 DSH 的授权语义单独处理。
- [DSH 的自动审查](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/experimental/auto-review/README.zh.md)在审查结果需要人工接手、且策略允许时发出审批请求。插件只处理仍可作答的请求，不改变审批策略。
- [DSH 快捷键](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/client/shortcuts/README.zh.md)负责 `interactiveToast.activity` 的录制、校验和持久化。界面调用 [DSH UI 组件](https://github.com/deepseek-ai/deepseek-harness/tree/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/client/ui-primitives)中的 Switch、Button、Input、Menu、ShortcutKeys 和 Modal，布局使用宿主主题变量。

- **提问通知。** 对照 Windows 上 Codex 桌面版的异步提问提醒，即使会话内有四个选项，横幅也只显示会话名、通用提示和关闭按钮。英文使用 “Your assistant has a question” 和 “Close”。中文使用“你的助手想问你一个问题”和“关闭”。插件由 Windows 处理关闭，点击正文回到 DSH 原会话。

## 接口与许可

- [DSH 语言服务](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/locale/README.md)。通过 `ctx.locale` 注册翻译并订阅语言变更。

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。针对 DSH 0.3.0-rc.3 和 rc.4 核对了 `session/event`、`uiSession.sessionStatus`、`uiWorkspace.openSession`、`remote.session.prompt`、PendingApproval 和 PendingQuestion。客户端用 DSH 插槽挂载，宿主与客户端使用自带 RPC。
- [Windows 应用通知结构](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-schema)、[进度条](https://learn.microsoft.com/en-us/uwp/schemas/tiles/toastschema/element-progress)、[激活回调](https://learn.microsoft.com/en-us/windows/win32/api/notificationactivationcallback/nf-notificationactivationcallback-inotificationactivationcallback-activate)、[快捷方式激活属性](https://learn.microsoft.com/en-us/windows/win32/properties/props-system-appusermodel-toastactivatorclsid)。
- [应用角标接口](https://www.w3.org/TR/badging/)。DSH 客户端通过 `navigator.setAppBadge()` 和 `navigator.clearAppBadge()` 设置与清除原生回退角标。辅助进程单独管理可选托盘图标。Windows 的 [SetOverlayIcon](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-itaskbarlist3-setoverlayicon) 在 96 DPI 下建议使用 16 像素图标。在 Windows 10、192 DPI 的本机对照中，窗口所属进程提交 32 像素图标时能保留单像素线条，独立进程直接操作 DSH 主窗口时返回 `0x80004005`。
- [WAVEFORMATEX](https://learn.microsoft.com/en-us/windows/win32/api/mmreg/ns-mmreg-waveformatex) 和 [SoundPlayer](https://learn.microsoft.com/en-us/dotnet/api/system.media.soundplayer)。
- 仓库从空目录初始化，未复制四个项目的实现或素材。代码和合成音效采用 [MIT](LICENSE)。将来若引入第三方源码或资源，按对应文件的许可保留作者、版权、许可文本和来源提交。参考 [GitHub 的 fork 关系说明](https://docs.github.com/en/pull-requests/reference/forks) 与 [MIT 许可原文](https://opensource.org/license/mit)。

- [Electron 44.11.5 的角标绘制](https://github.com/electron/electron/blob/v44.11.5/shell/browser/browser_win.cc#L604-L655)和[任务栏图标缩放](https://github.com/electron/electron/blob/v44.11.5/shell/browser/ui/win/taskbar_host.cc#L189-L239)使用固定的 16 像素画布。高清模式直接按物理像素绘制，原生角标仅在高清关闭或不可用时显示。
- [Microsoft Active Accessibility](https://learn.microsoft.com/en-us/windows/win32/api/oleacc/nf-oleacc-accessibleobjectfromwindow) 用于读取经典任务栏按钮的位置和可见状态。其他布局继续通过 [Windows UI Automation](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-overview) 在任务栏范围内定位 DSH 按钮。[分层窗口](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features#layered-windows) 搭配透明、不激活样式让鼠标操作穿透。
