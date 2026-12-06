import ARKit
import QuartzCore
import simd
import VPuppetLinkKit

/// Something that produces face samples: ARKit on a TrueDepth iPhone, or the
/// synthetic face (the simulator, or DEMO FACE on a phone).
protocol FaceSource: AnyObject {
    var onSample: ((FaceSample) -> Void)? { get set }
    func start()
    func stop()
    /// The next sample's head becomes neutral (ARKit only; the synthetic face is already centred).
    func recenter()
}

enum FaceSources {
    static var trueDepthAvailable: Bool { ARFaceTrackingConfiguration.isSupported }
}

/// ARKit face tracking. Samples arrive at the camera rate (60 Hz) on ARKit's delegate queue.
final class ARKitFaceSource: NSObject, FaceSource, ARSessionDelegate {
    var onSample: ((FaceSample) -> Void)?
    let session = ARSession()
    private var calibration = HeadCalibration()
    private var recenterNext = true
    private let start0 = CACurrentMediaTime()

    func start() {
        session.delegate = self
        let config = ARFaceTrackingConfiguration()
        config.maximumNumberOfTrackedFaces = 1
        config.isLightEstimationEnabled = false
        if let f = ARFaceTrackingConfiguration.supportedVideoFormats.first(where: { $0.framesPerSecond == 60 }) {
            config.videoFormat = f
        }
        session.run(config, options: [.resetTracking, .removeExistingAnchors])
    }

    func stop() { session.pause() }

    func recenter() { recenterNext = true }

    func session(_ session: ARSession, didUpdate anchors: [ARAnchor]) {
        guard let face = anchors.compactMap({ $0 as? ARFaceAnchor }).first, face.isTracked else { return }
        let q = HeadCalibration.rotation(of: face.transform)
        if recenterNext {
            calibration.recenter(q)
            recenterNext = false
        }
        var b: [String: Float] = [:]
        for (loc, v) in face.blendShapes { b[arkitName(fromRaw: loc.rawValue)] = v.floatValue }
        onSample?(FaceSample(blendshapes: b, head: calibration.relative(q), time: CACurrentMediaTime() - start0))
    }
}

/// The scripted face from VPuppetLinkKit, at 60 Hz.
final class SyntheticFaceSource: FaceSource {
    var onSample: ((FaceSample) -> Void)?
    private var timer: DispatchSourceTimer?
    private let queue = DispatchQueue(label: "vpuppet.link.synthetic")
    private var t0 = CACurrentMediaTime()

    func start() {
        t0 = CACurrentMediaTime()
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now(), repeating: 1.0 / 60)
        t.setEventHandler { [weak self] in
            guard let self else { return }
            onSample?(SyntheticFace.sample(at: CACurrentMediaTime() - t0))
        }
        t.resume()
        timer = t
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }

    func recenter() {}
}
