import AVFoundation
import SwiftUI

/// Camera window for the QR code Lights shows on the Mac.
struct ScanView: View {
    let found: (MacAddress) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var camera: CameraState = .asking
    @State private var wrong = false
    @State private var typing = false
    @State private var typed = ""

    enum CameraState { case asking, on, denied, missing }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if camera == .on { CameraView(read: read).ignoresSafeArea(); frame }
            VStack {
                HStack { Spacer(); Button { dismiss() } label: { Image(systemName: "xmark").font(.body.bold()).frame(width: 44, height: 44).background(.ultraThinMaterial, in: .circle) }.tint(.white).accessibilityLabel("Schließen") }
                Spacer()
                VStack(spacing: 14) {
                    Text(title).font(.headline)
                    Text(hint).font(.subheadline).foregroundStyle(.secondary)
                    if camera == .denied { Button("Einstellungen öffnen") { openURL(URL(string: UIApplication.openSettingsURLString)!) }.frame(minHeight: 44) }
                    Button("Adresse eintippen") { typing = true }.frame(minHeight: 44)
                }
                .multilineTextAlignment(.center).padding(18).frame(maxWidth: 420)
                .background(.ultraThinMaterial, in: .rect(cornerRadius: 20))
            }.padding(16)
        }
        .task { await ask() }
        .alert("Adresse vom Mac", isPresented: $typing) {
            TextField("MacBook.local:8080", text: $typed).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            Button("Verbinden") { read(typed) }
            Button("Abbrechen", role: .cancel) {}
        } message: { Text("Sie steht am Mac unter dem QR-Code.") }
    }

    private var title: String { wrong ? "Das ist nicht der Code von Lights" : camera == .denied ? "Kamera nicht erlaubt" : camera == .missing ? "Keine Kamera gefunden" : "QR-Code scannen" }
    private var hint: String { camera == .denied ? "Erlaube Lights die Kamera, um den Code zu scannen." : "Am Mac in Lights oben auf das Handy-Symbol klicken." }

    private var frame: some View {
        GeometryReader { g in
            let s = min(g.size.width, g.size.height) * 0.68
            ZStack {
                Color.black.opacity(0.45).mask { Rectangle().overlay { RoundedRectangle(cornerRadius: 28).frame(width: s, height: s).offset(y: -g.size.height * 0.08).blendMode(.destinationOut) }.compositingGroup() }
                RoundedRectangle(cornerRadius: 28).strokeBorder(.white, lineWidth: 3).frame(width: s, height: s).offset(y: -g.size.height * 0.08)
            }.frame(width: g.size.width, height: g.size.height)
        }.ignoresSafeArea().allowsHitTesting(false)
    }

    private func ask() async {
        guard AVCaptureDevice.default(for: .video) != nil else { camera = .missing; return }
        camera = await AVCaptureDevice.requestAccess(for: .video) ? .on : .denied
    }

    private func read(_ text: String) {
        guard let mac = MacAddress(text) else { wrong = true; return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        found(mac)
    }
}

struct CameraView: UIViewRepresentable {
    let read: (String) -> Void
    func makeUIView(context: Context) -> Preview { let v = Preview(); v.read = read; v.start(); return v }
    func updateUIView(_ v: Preview, context: Context) { v.read = read }
    static func dismantleUIView(_ v: Preview, coordinator: ()) { v.stop() }

    final class Preview: UIView, AVCaptureMetadataOutputObjectsDelegate {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        private var video: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        private let session = AVCaptureSession(), queue = DispatchQueue(label: "lights.camera")
        private var last = "", turn: AVCaptureDevice.RotationCoordinator?, watch: NSKeyValueObservation?
        var read: (String) -> Void = { _ in }

        func start() {
            guard let cam = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: cam), session.canAddInput(input) else { return }
            let out = AVCaptureMetadataOutput()
            session.beginConfiguration(); session.addInput(input)
            if session.canAddOutput(out) { session.addOutput(out); out.setMetadataObjectsDelegate(self, queue: .main); if out.availableMetadataObjectTypes.contains(.qr) { out.metadataObjectTypes = [.qr] } }
            session.commitConfiguration()
            video.session = session; video.videoGravity = .resizeAspectFill
            let t = AVCaptureDevice.RotationCoordinator(device: cam, previewLayer: video); turn = t
            watch = t.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak self] t, _ in
                let a = t.videoRotationAngleForHorizonLevelPreview
                DispatchQueue.main.async { if let c = self?.video.connection, c.isVideoRotationAngleSupported(a) { c.videoRotationAngle = a } }
            }
            queue.async { [session] in session.startRunning() }
        }
        func stop() { watch = nil; queue.async { [session] in session.stopRunning() } }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard let s = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, s != last else { return }
            last = s; read(s)
        }
    }
}
