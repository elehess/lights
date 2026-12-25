import SwiftUI
import WebKit

/// The remote itself comes from the Mac, so phone and Mac always fit together and an update of Lights brings the new remote along.
struct RemoteView: View {
    let mac: MacAddress, leave: () -> Void, scan: () -> Void
    @State private var state: Web.State = .loading
    @State private var attempt = 0

    var body: some View {
        ZStack {
            Color.ground.ignoresSafeArea()
            Web(mac: mac, state: $state, scan: scan).id(attempt).ignoresSafeArea().opacity(state == .ready ? 1 : 0)
            if state == .loading {
                VStack(spacing: 16) { ProgressView().controlSize(.large); Text("Suche \(mac.name) …").foregroundStyle(.secondary); Button("Abbrechen", action: leave).frame(minHeight: 44) }
            } else if state == .failed {
                VStack(spacing: 12) {
                    Image(systemName: "wifi.exclamationmark").font(.system(size: 44)).foregroundStyle(.secondary)
                    Text("\(mac.name) nicht erreichbar").font(.title3.bold())
                    Text("Ist Lights am Mac offen und dein Handy im selben WLAN? Unter Einstellungen → Lights muss „Lokales Netzwerk“ an sein.").font(.subheadline).foregroundStyle(.secondary)
                    Button { state = .loading; attempt += 1 } label: { Text("Nochmal versuchen").font(.headline).frame(maxWidth: .infinity).frame(height: 52).foregroundStyle(.white).background(Color.accentBlue, in: .rect(cornerRadius: 14)) }.padding(.top, 10)
                    Button("Anderen Mac scannen", action: scan).frame(minHeight: 44)
                }.multilineTextAlignment(.center).padding(24).frame(maxWidth: 420)
            }
        }
    }
}

struct Web: UIViewRepresentable {
    enum State { case loading, ready, failed }
    let mac: MacAddress
    @Binding var state: State
    let scan: () -> Void

    func makeCoordinator() -> Guide { Guide(self) }
    func makeUIView(context: Context) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.userContentController.add(context.coordinator, name: "lights")
        let w = WKWebView(frame: .zero, configuration: c)
        w.isOpaque = false; w.backgroundColor = UIColor(Color.ground)
        w.scrollView.contentInsetAdjustmentBehavior = .never; w.scrollView.bounces = false
        w.navigationDelegate = context.coordinator
        w.load(URLRequest(url: mac.page(deviceName: UIDevice.current.name), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12))
        return w
    }
    func updateUIView(_ w: WKWebView, context: Context) { context.coordinator.web = self }
    static func dismantleUIView(_ w: WKWebView, coordinator: Guide) { w.configuration.userContentController.removeScriptMessageHandler(forName: "lights"); w.stopLoading(); w.loadHTMLString("", baseURL: nil) }

    final class Guide: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var web: Web
        private let soft = UIImpactFeedbackGenerator(style: .light), hard = UIImpactFeedbackGenerator(style: .heavy)
        init(_ w: Web) { web = w }

        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
            guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.host.lowercased() == web.mac.host, let d = m.body as? [String: Any] else { return }
            switch d["a"] as? String {
            case "haptic": ((d["v"] as? Double ?? 0) > 20 ? hard : soft).impactOccurred()
            case "scan": web.scan()
            default: break
            }
        }
        // only the remote page of this Mac may open in here
        func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let u = a.request.url else { return .cancel }
            return u.absoluteString == "about:blank" || (u.host?.lowercased() == web.mac.host && (u.port ?? 80) == web.mac.port && u.path == "/r") ? .allow : .cancel
        }
        func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            if let h = r.response as? HTTPURLResponse, h.statusCode != 200 { web.state = .failed; return .cancel }
            return .allow
        }
        func webView(_ w: WKWebView, didFinish n: WKNavigation!) { if web.state == .loading { web.state = .ready } }
        func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { web.state = .failed }
        func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { web.state = .failed }
        func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }
    }
}
