import SwiftUI

@main
struct LightsApp: App {
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup { StartView().preferredColorScheme(.dark).tint(.accentBlue) }
            .onChange(of: phase) { _, p in UIApplication.shared.isIdleTimerDisabled = p == .active }   // a remote should not go dark during a set
    }
}

extension Color {
    static let ground = Color(red: 28/255, green: 28/255, blue: 30/255)
    static let card = Color(red: 44/255, green: 44/255, blue: 46/255)
    static let accentBlue = Color(red: 10/255, green: 132/255, blue: 1)
}

/// The address of Lights on a Mac, as it stands in the QR code. Nothing but a Mac in the own network is accepted.
struct MacAddress: Equatable {
    let host: String, port: Int

    init?(_ text: String) {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.contains("://") { t = "http://" + t }
        guard let u = URLComponents(string: t), u.scheme == "http", u.user == nil, u.password == nil,
              let h = u.host?.lowercased(), Self.isLocal(h), ["", "/", "/r", "/r/"].contains(u.path) else { return nil }
        host = h; port = u.port ?? 8080
    }

    static func isLocal(_ h: String) -> Bool {
        #if targetEnvironment(simulator)
        if h == "localhost" { return true }
        #endif
        if h.hasSuffix(".local") { return h.count > 6 }
        let p = h.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) ?? -1 }
        guard p.count == 4, p.allSatisfy({ (0...255).contains($0) }) else { return false }
        return p[0] == 10 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && (16...31).contains(p[1])) || (p[0] == 169 && p[1] == 254)
    }

    var text: String { "\(host):\(port)" }
    var name: String { host.hasSuffix(".local") ? String(host.dropLast(6)).replacingOccurrences(of: "-", with: " ") : host }

    func page(deviceName: String) -> URL {
        var c = URLComponents(); c.scheme = "http"; c.host = host; c.port = port; c.path = "/r"
        c.queryItems = [URLQueryItem(name: "name", value: String(deviceName.prefix(24)))]
        return c.url!
    }
}
