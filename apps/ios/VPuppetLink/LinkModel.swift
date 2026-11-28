import Foundation
import SwiftUI
import VPuppetLinkKit

/// App state: where to send, what produces the face, and the stream itself.
@MainActor
final class LinkModel: ObservableObject {
    @AppStorage("host") var host = ""
    @AppStorage("port") var port = 39539
    @AppStorage("demoFace") var demoFace = false

    @Published private(set) var streaming = false
    @Published private(set) var found: [VPuppetService] = []
    @Published private(set) var rate: Double = 0
    @Published private(set) var lastError: String?
    /// A few values for the on-screen readout.
    @Published private(set) var readout: [String: Float] = [:]
    @Published private(set) var headDegrees: SIMD3<Float> = .zero

    let trueDepth = FaceSources.trueDepthAvailable
    /// The simulator (no TrueDepth) always uses the synthetic face.
    var usesSyntheticFace: Bool { !trueDepth || demoFace }

    private var source: FaceSource?
    private var sender: VMCSender?
    private let browser = VPuppetBrowser()
    private var count = 0
    private var rateStart = Date()
    private var lastUI = Date.distantPast

    init() {
        browser.onChange = { [weak self] list in
            Task { @MainActor in
                guard let self else { return }
                self.found = list.sorted { $0.name < $1.name }
                // First VPuppet found, and nothing chosen yet: use it.
                if self.host.isEmpty, let first = self.found.first {
                    self.host = first.host
                    self.port = Int(first.port)
                }
            }
        }
        browser.start()
    }

    func choose(_ s: VPuppetService) {
        host = s.host
        port = Int(s.port)
        if streaming { restart() }
    }

    func toggle() { streaming ? stop() : start() }

    func start() {
        guard !host.isEmpty, (1...65535).contains(port) else {
            lastError = String(localized: "Enter VPuppet's address first.")
            return
        }
        lastError = nil
        let sender = VMCSender(host: host, port: UInt16(port))
        let source: FaceSource = usesSyntheticFace ? SyntheticFaceSource() : ARKitFaceSource()
        source.onSample = { [weak self, sender] s in
            sender.send(s)
            Task { @MainActor in self?.observe(s, sender) }
        }
        source.start()
        self.sender = sender
        self.source = source
        count = 0
        rateStart = Date()
        streaming = true
    }

    func stop() {
        source?.stop()
        sender?.cancel()
        source = nil
        sender = nil
        streaming = false
        rate = 0
    }

    func restart() {
        stop()
        start()
    }

    func recenter() { source?.recenter() }

    private func observe(_ s: FaceSample, _ sender: VMCSender) {
        count += 1
        let now = Date()
        let dt = now.timeIntervalSince(rateStart)
        if dt >= 1 {
            rate = Double(count) / dt
            count = 0
            rateStart = now
            lastError = sender.lastError
        }
        guard now.timeIntervalSince(lastUI) > 1.0 / 15 else { return }
        lastUI = now
        readout = s.blendshapes.filter { ["eyeBlinkLeft", "eyeBlinkRight", "jawOpen", "mouthSmileLeft", "browInnerUp"].contains($0.key) }
        // Yaw (+ = turned to the user's left), pitch (+ = down), roll, for the readout.
        let f = s.head.act([0, 0, 1]), up = s.head.act([0, 1, 0])
        headDegrees = [atan2(f.x, f.z), asin(max(-1, min(1, -f.y))), atan2(-up.x, up.y)] * (180 / .pi)
    }
}
