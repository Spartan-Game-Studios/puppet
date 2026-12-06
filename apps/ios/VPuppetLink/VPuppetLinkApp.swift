import SwiftUI

/// VPuppet Link: the iPhone's TrueDepth face tracking (ARKit, 52 blendshapes
/// + head rotation) streamed to VPuppet's VMC input. On the iOS Simulator,
/// which has no TrueDepth camera, it streams a synthetic face instead.
@main
struct VPuppetLinkApp: App {
    @StateObject private var model = LinkModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        }
    }
}
