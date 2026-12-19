# 第三方组件与许可

本项目的 JavaScript、C# 源码及两段自制提示音按 [MIT](LICENSE) 分发。音效由 [scripts/tones.js](scripts/tones.js) 合成。

## 随安装包分发的文件

0.3.3 的安装包只包含本项目的源文件、原创音频、测试、许可和文档。没有捆绑 Node.js、React、DeepSeek Harness、.NET、其他插件或预编译二进制文件。当前没有需随包再分发的第三方许可文本。

通知注册、开始菜单快捷方式和托盘在运行时引用本机 DeepSeek Harness 桌面版自带的图标。图标归原权利人所有，安装包不包含这些文件。

## 运行环境

| 组件 | 使用方式 | 许可或使用条款 |
| --- | --- | --- |
| DeepSeek Harness | 宿主提供会话、审批、快捷键、设置和 UI 组件 | [MIT](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/LICENSE) |
| React | 由 DSH 的模块加载器提供 | [MIT](https://github.com/facebook/react/blob/main/LICENSE) |
| Node.js | 使用宿主运行时和内置模块 | [Node.js 许可及所含组件声明](https://github.com/nodejs/node/blob/main/LICENSE) |
| Windows、WinRT 和 .NET Framework | 调用系统提供的编译器与本机 API | [Microsoft 软件许可条款](https://www.microsoft.com/useterms) |

## 设计参考

四款参考插件、Codex 交互和 Windows API 的出处列于 [REFERENCES.md](REFERENCES.md)。本项目独立维护，与 DeepSeek、OpenAI、Microsoft 及参考项目维护者没有官方隶属关系。
