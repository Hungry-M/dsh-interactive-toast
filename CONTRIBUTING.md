# 参与 DSH Interactive Toast

请在提交前阅读本页的授权条件。小改动可以直接发起 PR。涉及新增权限、持久化数据或网络访问时，请说明用户能看到的变化以及如何停用。

## 提交和署名

每个 PR 的每个提交都要符合 [Developer Certificate of Origin 1.1](https://developercertificate.org/)，并包含提交者本人写入的 `Signed-off-by` 行。确认你有权贡献这份改动后，可使用以下命令。

```sh
git commit -s -m "Describe the change"
```

签署行会包含 Git 身份和邮箱，公开后任何人都能看到。可在提交前设置 GitHub 提供的隐藏邮箱地址。请检查自己的提交，勿替他人作出声明。

## 贡献许可与再许可

项目按 [MIT](LICENSE) 分发。贡献者保留著作权，并授予维护者下述再许可权。DCO 用于确认贡献来源和提交权利，再许可权由本条款单独约定。

> By submitting a contribution, you grant the maintainer a perpetual,
> worldwide, non-exclusive, royalty-free, irrevocable license to reproduce,
> modify, distribute, and relicense your contribution, alone or as part of this
> project, under any OSI-approved license, including future versions of this
> project's license. You retain copyright in your contribution.

授权范围包括单独使用贡献，或将其与本项目一起在任何 [OSI 批准的许可证](https://opensource.org/licenses) 下重新许可。授权为全球、永久、非独占、免版税且不可撤销。

## 验证改动

使用 Node.js 22 或以上版本。此项目没有需要安装的 npm 依赖。

```powershell
npm.cmd test
npm.cmd run test:windows
npm.cmd pack --dry-run --ignore-scripts
```

第二条命令需要 Windows x64、.NET Framework 和 Windows 元数据。它会编译离线测试程序，不会修改系统通知设置。只修改文档时检查链接与安装步骤即可。

- 触及回复或审批时，覆盖请求被替换、过期和重复点击的情况。测试采用虚构数据。
- 触及打包时，检查归档中的文件清单与版本。保持 `package.json` 的文件列表逐项列出可分发文件。
- 引入第三方代码或音频时，记录来源、版本和许可，按需附上完整许可和署名。
- 请勿提交本机路径、会话正文、私人配置、个人令牌或未脱敏的截图。安全问题依照 [SECURITY.md](SECURITY.md) 私下报告。
