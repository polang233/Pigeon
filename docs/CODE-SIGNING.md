# 代码签名与隐私 · Code signing policy and privacy

> **状态：草稿，尚未签名。** 正准备申请 SignPath Foundation 的免费签名。获批前，Windows 安装包都没有数字签名。
>
> **Status: draft. Releases are not signed yet.** Pigeon is preparing its application to SignPath Foundation. Until it is approved, Windows installers carry no digital signature.

[English](#code-signing-policy) · [中文](#代码签名政策)

## Code signing policy

Once the application is approved, this statement will apply to signed Windows releases:

> Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

**Roles**

- Committers and reviewers: [polang233](https://github.com/polang233)
- Approvers: [polang233](https://github.com/polang233)

Changes from anyone else are reviewed by a committer before they are merged. Every signing request needs manual approval from an approver.

**What gets signed**

- `Pigeon.exe`, `Pigeon.Job.exe` and `PigeonSetup.exe`, all built from this repository by [GitHub Actions](../.github/workflows/windows.yml). They share the product name `Pigeon` and the release version.
- The Microsoft WebView2 libraries in the package come unmodified from the official NuGet package, pinned by SHA-256. They are not signed with the project's certificate.

**Uninstalling on Windows**

Quit Pigeon from the system tray, then uninstall it from **Settings → Apps → Installed apps**, or run `PigeonSetup.exe --remove`. Pigeon asks you to disconnect any clients that still use it first. Settings and task history are kept.

**Reporting a problem**

If a signed file looks wrong or behaves unexpectedly, [open an issue](https://github.com/polang233/Pigeon/issues).

## Privacy

Pigeon has no accounts, no cloud service, and no analytics or telemetry. Settings and task history stay on your computer. Pigeon connects to other systems in these cases:

- **Update checks.** Pigeon asks GitHub for the latest release when it starts and when you check manually. The request contains no device information and no installed version. You can turn off the automatic check in Settings → About. On macOS, Pigeon downloads an update from GitHub when you choose to install it.
- **Tasks you or your agents send.** The task text and attached material go to the agent client you selected, which may send them to its own model provider. That provider's privacy policy applies.
- **Agent status.** Pigeon may run installed agent clients, or read from a local Magpie, to check sign-in and quota. Those tools may contact their own services.
- **Other computers.** Tasks go to another computer only if you set one up, through SSH or the Codex app. Pigeon asks before sending by default.
- **Extensions page (macOS).** The catalog and its preview images may be refreshed online.

The Windows app displays its interface with Microsoft Edge WebView2, which is covered by the [Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement).

## 代码签名政策

申请获批后，已签名的 Windows 版适用这条声明：

> 免费代码签名由 [SignPath.io](https://signpath.io) 提供，证书由 [SignPath Foundation](https://signpath.org) 签发。

- **提交和审查：** [polang233](https://github.com/polang233)。其他人的改动要先经审查才能合并。
- **批准签名：** [polang233](https://github.com/polang233)。每次签名都要手动批准。
- **签名范围：** `Pigeon.exe`、`Pigeon.Job.exe` 和 `PigeonSetup.exe`，都由 [GitHub Actions](../.github/workflows/windows.yml) 从本仓库构建，产品名和版本号一致。安装包里的 WebView2 组件来自微软官方 NuGet 包，按 SHA-256 核对，不使用本项目的证书签名。
- **卸载：** 先从托盘退出，再到 **设置 → 应用 → 已安装的应用** 卸载，也可以运行 `PigeonSetup.exe --remove`。仍有客户端在用 Pigeon 时，会请你先断开。设置和任务记录会保留。
- **报告问题：** 签名文件有异常时，请[提 issue](https://github.com/polang233/Pigeon/issues)。

## 隐私

Pigeon 没有账号和云端服务，也不收集使用数据。设置和任务记录留在本机。以下情况会连接其他系统：

- **检查更新。** 启动时和手动检查时，向 GitHub 查询最新版本，不发送设备信息或本机版本号。自动检查可在“设置 → 关于”关闭。Mac 版在你选择更新后，从 GitHub 下载安装包。
- **派出的任务。** 任务正文和附带材料会交给你选的客户端，可能由它的模型服务处理，适用该服务的隐私政策。
- **查询状态。** Pigeon 可能运行已安装的客户端或读取本机 Magpie，查看登录状态和额度。这些工具可能连接各自的服务。
- **其他电脑。** 只有你设置过之后，才会经 SSH 或 Codex 应用发往别的电脑，默认先问你。
- **扩展页（Mac 版）。** 可能联网更新目录和预览图。

Windows 版用微软 Edge WebView2 显示界面，适用[微软隐私声明](https://privacy.microsoft.com/privacystatement)。
