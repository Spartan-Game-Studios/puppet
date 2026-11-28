// swift-tools-version: 5.10
// The phone-independent half of VPuppet Link: OSC/VMC encoding, the ARKit ->
// VMC mapping and the synthetic face the simulator uses. No ARKit here, so it
// builds and tests on macOS (`swift test`).
import PackageDescription

let package = Package(
    name: "VPuppetLinkKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "VPuppetLinkKit", targets: ["VPuppetLinkKit"]),
        .executable(name: "vpuppet-link-mock", targets: ["vpuppet-link-mock"]),
    ],
    targets: [
        .target(name: "VPuppetLinkKit"),
        .executableTarget(name: "vpuppet-link-mock", dependencies: ["VPuppetLinkKit"]),
        .testTarget(name: "VPuppetLinkKitTests", dependencies: ["VPuppetLinkKit"]),
    ]
)
