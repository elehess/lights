import SwiftUI

struct StartView: View {
    @AppStorage("mac") private var saved = ""
    @State private var open: MacAddress?
    @State private var scanning = false
    @State private var first = true

    var body: some View {
        ZStack {
            Color.ground.ignoresSafeArea()
            if let mac = open {
                RemoteView(mac: mac, leave: { open = nil }, scan: { open = nil; scanning = true }).id(mac.text)
            } else { start }
        }
        .fullScreenCover(isPresented: $scanning) {
            ScanView { mac in saved = mac.text; open = mac; scanning = false }
        }
        .onAppear { if first { first = false; open = MacAddress(saved) } }       // the Mac from last time: straight to the lights
    }

    private var start: some View {
        VStack(spacing: 0) {
            Spacer()
            LogoView().padding(.bottom, 28)
            Text("Lights").font(.largeTitle.bold())
            Text("Dein Handy als Fernbedienung für die Lichter.")
                .foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.top, 6)
            Spacer()
            VStack(alignment: .leading, spacing: 16) {
                step("1", "Öffne Lights am Mac und klick oben auf das Handy-Symbol.")
                step("2", "Tipp hier auf Verbinden und scanne den QR-Code.")
                step("3", "Erlaube dein Handy am Mac.")
            }
            .padding(18).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.card, in: .rect(cornerRadius: 18))
            Button { scanning = true } label: {
                Text("Verbinden").font(.headline).frame(maxWidth: .infinity).frame(height: 52)
                    .foregroundStyle(.white).background(Color.accentBlue, in: .rect(cornerRadius: 14))
            }.padding(.top, 16)
            if let mac = MacAddress(saved) {
                Button("Weiter mit \(mac.name)") { open = mac }.frame(height: 48).padding(.top, 4)
            }
        }
        .frame(maxWidth: 460).padding(.horizontal, 20).padding(.bottom, 12)
    }

    private func step(_ n: String, _ t: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(n).font(.subheadline.bold()).foregroundStyle(Color.accentBlue).frame(width: 14)
            Text(t).font(.subheadline)
        }
    }
}

struct LogoView: View {
    var body: some View {
        VStack(spacing: 9) { ForEach([1.0, 0.7, 0.45], id: \.self) { o in Capsule().fill(Color(red: 0.25, green: 0.75, blue: 1).opacity(o)).frame(width: 66, height: 9) } }
            .accessibilityHidden(true)
    }
}
