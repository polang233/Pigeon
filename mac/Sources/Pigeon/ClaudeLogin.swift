import AppKit
import PigeonNotch
import WebKit

/// 只装在应用主窗口上。窗口重建时仍用同一个处理器，确认和等待浏览器授权共用一个忙碌标记。
@MainActor
final class ClaudeLogin: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "pigeonClaudeLogin"

    enum Code: String, Sendable {
        case ok, cancelled, unavailable, timeout, failed, busy, disabled
        var reply: [String: Any] { ["ok": self == .ok, "code": rawValue] }
    }

    private weak var view: WKWebView?
    private weak var window: NSWindow?
    private weak var hub: Hub?
    private var confirmation: NSAlert?
    private var busy = false

    func attach(to view: WKWebView, in window: NSWindow, hub: Hub) {
        detach()
        self.view = view
        self.window = window
        self.hub = hub
        view.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: Self.name)
    }

    func detach() {
        cancelConfirmation()
        view?.configuration.userContentController.removeScriptMessageHandler(forName: Self.name, contentWorld: .page)
        view = nil
        window = nil
        hub = nil
    }

    func cancelConfirmation() {
        guard let sheet = confirmation?.window, let window, sheet.sheetParent === window else { return }
        window.endSheet(sheet, returnCode: .cancel)
    }

    /// 导航允许的其他本机地址、继承来源的 about:blank 和子框架都不能调用。
    static func accepts(body: Any, mainFrame: Bool, scheme: String, host: String, port: Int,
                        request: URL?, page: URL?, hubPort: UInt16) -> Bool {
        func matches(_ url: URL?) -> Bool {
            guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
            return parts.scheme == "http" && parts.percentEncodedHost == "127.0.0.1" && parts.port == Int(hubPort)
                && parts.user == nil && parts.password == nil
        }
        return body as? String == "login" && mainFrame && scheme == "http" && host == "127.0.0.1"
            && port == Int(hubPort) && matches(request) && matches(page)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard let view, let window, let hub, message.name == Self.name,
              controller === view.configuration.userContentController, message.webView === view, frame.webView === view
        else { return replyHandler(Code.unavailable.reply, nil) }

        func validSource() -> Bool {
            self.view === view && self.window === window && self.hub === hub &&
                view.window === window && window.contentView === view && window.isVisible && !window.isMiniaturized &&
                !view.isLoading && Self.accepts(body: message.body, mainFrame: frame.isMainFrame,
                                                scheme: origin.protocol, host: origin.host, port: origin.port,
                                                request: frame.request.url, page: view.url, hubPort: hub.port)
        }
        guard validSource() else { return replyHandler(Code.unavailable.reply, nil) }
        guard !busy, window.attachedSheet == nil else { return replyHandler(Code.busy.reply, nil) }
        guard window.isKeyWindow else { return replyHandler(Code.unavailable.reply, nil) }

        Task { @MainActor in
            let result = await request(check: {
                let denial = await hub.claudeLoginDenial()
                return validSource() ? denial : .unavailable
            }, confirm: {
                guard window.isKeyWindow, window.attachedSheet == nil else { return false }
                return await self.confirm(in: window)
            }, login: {
                await ClaudeLoginCommand.run()
            })
            replyHandler(result.reply, nil)
        }
    }

    func request(check: () async -> Code?, confirm: () async -> Bool, login: () async -> Code) async -> Code {
        guard !busy else { return .busy }
        busy = true
        defer { busy = false }
        if let denial = await check() { return denial }
        guard await confirm() else { return .cancelled }
        if let denial = await check() { return denial }
        return await login()
    }

    private func confirm(in window: NSWindow) async -> Bool {
        let alert = NSAlert()
        // 安全提示不能在词表缺失时只显示键名。
        func label(_ key: String, _ fallback: String) -> String {
            let value = tr(key)
            return value == key || value.isEmpty ? fallback : value
        }
        alert.messageText = label("claudeLogin.title", "登录 Claude Code？")
        alert.informativeText = label("claudeLogin.body", "将调用本机 Claude Code 的官方订阅登录，请在浏览器中授权。Pigeon 不读取凭据，也不操作 Claude 窗口。")
        alert.addButton(withTitle: label("common.cancel", "取消")).keyEquivalent = "\u{1b}"
        alert.addButton(withTitle: label("claudeLogin.confirm", "前往浏览器授权")).keyEquivalent = ""
        confirmation = alert
        defer { confirmation = nil }
        return await alert.beginSheetModal(for: window) == .alertSecondButtonReturn
    }
}

extension Hub {
    /// 取消前只看已有的接入检查和本机开关，不启动任何进程。
    fileprivate func claudeLoginDenial() async -> ClaudeLogin.Code? {
        await withCheckedContinuation { continuation in
            queue.async {
                guard Dispatch.Roster(Settings.object()).canReceive("claude") else {
                    return continuation.resume(returning: .disabled)
                }
                continuation.resume(returning: self.dispatchInput.claude.canLogin ? nil : .unavailable)
            }
        }
    }
}
