# 设计参考与来源

DSH Notify Kit 以独立仓库开发，按 DeepSeek Harness 的公开接口和 Windows API 重写通知链路。以下项目为设计参考，无需一并安装。表中链接指向核对说明时的仓库快照。

## 四款 DSH 插件

| 项目与版本 | 采用的设计 | 本仓库的实现 |
| --- | --- | --- |
| [Jae1010 / dsh-session-toast-notification 1.1.12](https://github.com/Jae1010/dsh-session-toast-notification/tree/53fe401608cac43cd3903fe52e820701097170ce) | 按会话静音、通知内答题和授权、托盘查漏 | `client.js` 读取 DSH 当前请求，`lib/content.js` 生成选项。独立托盘悬停预览至多两个标题，右键查看分组列表。 |
| [KeS1Ke / @kesike/reminder-dsh 0.2.7](https://github.com/KeS1Ke/reminder-dsh/blob/44cda188a963921f02baaf3dc8a4e182fabfbebe/README.zh-CN.md) | 完成后直接续聊、Windows 原生激活、可独立使用角标 | `native/Activation.cs` 接收按钮和文字，`lib/coordinator.js` 核对通知与会话。完成预览只取末条助手消息的开头。 |
| [game25011 / dsh-notify-lite 0.6.1](https://github.com/game25011/dsh-notify-lite/tree/04c595c55e98a27a40a6c42666547ba26fa4cab4) | 主会话去重、前台避让、连续目标合并、通知倒计时 | `lib/coordinator.js` 合并未读与待办，`native/Bridge.cs` 在开启自动清除时更新原生进度条。 |
| [ahian-lee / @ahian-lee/dsh-attention-notifier 0.5.1](https://github.com/ahian-lee/dsh-attention-notifier/tree/ed38d802a9253bff8c233e2bad08dc409691cc86) | 完成和等待操作使用不同声音、任务栏闪烁与数字角标 | `scripts/tones.js` 合成两段原创 WAV，`native/Shell.cs` 用 FlashWindowEx 和 ITaskbarList3 控制任务栏。 |

## Codex 桌面端行为

[OpenAI 桌面通知与活动视图](https://learn.chatgpt.com/docs/notifications?surface=app)介绍了每轮完成、等待权限、等待回答三类开关，以及 Windows 的 Ctrl+Alt+U。以下具体行为依据 Windows 本地安装包 OpenAI.Codex 26.1215.5372.0 的应用逻辑和音频头信息整理，仅描述该版本。

- **事件和输入分开理解。** 一轮完成可以同时显示正文、支持点击返回和输入下一条消息。权限请求可用按钮决定。等待输入也可以只提供跳转，让用户在完整会话里作答。按交互看，有阅读、按钮选择、文本输入与点按跳转，几种形式可以组合。
- **普通完成通知使用末条助手消息。** 常规路径读取 `lastAgentMessage`，特定结果就绪、定时任务等路径可有专用文案或摘要，无正文时也有通用文案。横幅可见的字数受系统布局影响。DSH Notify Kit 在本地清理常见 Markdown 后默认取前 160 个可见字符。这个上限由插件自行设定。
- **应用内与系统表面。** 活动中心、托盘菜单和角标各有自己的显示位置。DSH 的标准授权请求只提供本次允许和拒绝两种答复。需要审阅计划或决定持久权限时，插件打开原会话。
- **声音。** 本地检查到默认音频为 48 kHz、16 位、双声道 PCM WAV，约 0.57 秒。两段内置提示音使用相同编码，由本项目的合成器生成。仓库不含 Codex 的音频、图标或程序文件。

## 接口与许可

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。针对本地 0.3.0-rc.3 核对了 `session/event`、`uiSession.sessionStatus`、`uiWorkspace.openSession`、`remote.session.prompt`、PendingApproval 和 PendingQuestion。客户端用 DSH 插槽挂载，宿主与客户端使用自带 RPC。
- [Windows 应用通知结构](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-schema)、[进度条](https://learn.microsoft.com/en-us/uwp/schemas/tiles/toastschema/element-progress)、[激活回调](https://learn.microsoft.com/en-us/windows/win32/api/notificationactivationcallback/nf-notificationactivationcallback-inotificationactivationcallback-activate)、[快捷方式激活属性](https://learn.microsoft.com/en-us/windows/win32/properties/props-system-appusermodel-toastactivatorclsid)。
- [WAVEFORMATEX](https://learn.microsoft.com/en-us/windows/win32/api/mmreg/ns-mmreg-waveformatex) 和 [SoundPlayer](https://learn.microsoft.com/en-us/dotnet/api/system.media.soundplayer)。
- 仓库从空目录初始化，未复制四个项目的实现或素材。代码和合成音效采用 [MIT](LICENSE)。将来若引入第三方源码或资源，按对应文件的许可保留作者、版权、许可文本和来源提交。参考 [GitHub 的 fork 关系说明](https://docs.github.com/en/pull-requests/reference/forks) 与 [MIT 许可原文](https://opensource.org/license/mit)。
