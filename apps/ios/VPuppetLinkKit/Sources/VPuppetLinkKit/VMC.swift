import Foundation
import simd

/// One face sample, whatever produced it (ARKit on a phone, the synthetic face
/// on the simulator).
public struct FaceSample: Equatable {
    /// ARKit blendshape name (VPuppet's spelling: `eyeBlinkLeft`, `jawOpen`) -> 0...1.
    public var blendshapes: [String: Float]
    /// Head rotation relative to the neutral pose, in avatar space: right-handed,
    /// +Y up, the avatar faces +Z, its left is +X. ARKit's face coordinate
    /// system is the same frame (x is the face's own left, z out of the face).
    public var head: simd_quatf
    /// Seconds, monotonically increasing.
    public var time: Double

    public init(blendshapes: [String: Float], head: simd_quatf, time: Double) {
        self.blendshapes = blendshapes
        self.head = head
        self.time = time
    }
}

/// The 52 ARKit blendshapes, as VPuppet (src/core/blendshapes.ts) names them.
public let arkitNames: [String] = [
    "eyeBlinkLeft", "eyeLookDownLeft", "eyeLookInLeft", "eyeLookOutLeft", "eyeLookUpLeft",
    "eyeSquintLeft", "eyeWideLeft",
    "eyeBlinkRight", "eyeLookDownRight", "eyeLookInRight", "eyeLookOutRight", "eyeLookUpRight",
    "eyeSquintRight", "eyeWideRight",
    "jawForward", "jawLeft", "jawRight", "jawOpen",
    "mouthClose", "mouthFunnel", "mouthPucker", "mouthLeft", "mouthRight",
    "mouthSmileLeft", "mouthSmileRight", "mouthFrownLeft", "mouthFrownRight",
    "mouthDimpleLeft", "mouthDimpleRight", "mouthStretchLeft", "mouthStretchRight",
    "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
    "mouthPressLeft", "mouthPressRight", "mouthLowerDownLeft", "mouthLowerDownRight",
    "mouthUpperUpLeft", "mouthUpperUpRight",
    "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
    "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
    "noseSneerLeft", "noseSneerRight",
    "tongueOut",
]

/// ARKit's raw `BlendShapeLocation` value (`eyeBlink_L`) -> the standard name (`eyeBlinkLeft`).
public func arkitName(fromRaw raw: String) -> String {
    if raw.hasSuffix("_L") { return String(raw.dropLast(2)) + "Left" }
    if raw.hasSuffix("_R") { return String(raw.dropLast(2)) + "Right" }
    return raw
}

public enum VMC {
    /// Avatar space -> VMC's Unity convention (left-handed, X mirrored), the
    /// inverse of VPuppet's `fromUnityRotation` (src/vmc/vmcInput.ts).
    public static func toUnity(_ q: simd_quatf) -> (Float, Float, Float, Float) {
        (q.imag.x, -q.imag.y, -q.imag.z, q.real)
    }

    /// q raised to `t` (a fraction of its rotation), the shortest way.
    public static func fraction(_ q: simd_quatf, _ t: Float) -> simd_quatf {
        let s = q.real < 0 ? simd_quatf(vector: -q.vector) : q
        return simd_slerp(simd_quatf(ix: 0, iy: 0, iz: 0, r: 1), s, t)
    }

    /// Neck and head share the rotation 40 / 60, as VPuppet does for the webcam.
    public static let neckShare: Float = 0.4

    public static func boneMessage(_ unityName: String, _ q: simd_quatf) -> OSCMessage {
        let (x, y, z, w) = toUnity(q)
        return OSCMessage("/VMC/Ext/Bone/Pos", [.string(unityName), .float(0), .float(0), .float(0), .float(x), .float(y), .float(z), .float(w)])
    }

    /// Everything one sample sends, in order: status, time, neck and head
    /// bones, the 52 blendshapes, then Apply (the receiver shows blendshapes on Apply).
    public static func messages(for s: FaceSample) -> [OSCMessage] {
        var m: [OSCMessage] = [
            OSCMessage("/VMC/Ext/OK", [.int(1)]),
            OSCMessage("/VMC/Ext/T", [.float(Float(s.time))]),
            boneMessage("Neck", fraction(s.head, neckShare)),
            boneMessage("Head", fraction(s.head, 1 - neckShare)),
        ]
        for name in arkitNames {
            let v = min(1, max(0, s.blendshapes[name] ?? 0))
            m.append(OSCMessage("/VMC/Ext/Blend/Val", [.string(name), .float(v)]))
        }
        m.append(OSCMessage("/VMC/Ext/Blend/Apply"))
        return m
    }

    /// The datagrams for one sample. Each stays under a Wi-Fi MTU, so nothing
    /// is IP-fragmented; Apply is in the last one, so the receiver applies a
    /// whole face at once.
    public static let maxDatagram = 1200

    public static func datagrams(for s: FaceSample) -> [Data] {
        OSC.bundles(messages(for: s), maxBytes: maxDatagram)
    }
}

/// Head rotation relative to a neutral pose the user sets (RECENTER).
public struct HeadCalibration {
    public var neutral = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)

    public init() {}

    /// The face's rotation in its tracking frame (ARKit: the face anchor's world transform).
    public static func rotation(of transform: simd_float4x4) -> simd_quatf {
        let m = simd_float3x3(
            simd_normalize(simd_make_float3(transform.columns.0)),
            simd_normalize(simd_make_float3(transform.columns.1)),
            simd_normalize(simd_make_float3(transform.columns.2)))
        return simd_normalize(simd_quatf(m))
    }

    public mutating func recenter(_ current: simd_quatf) { neutral = current }

    /// Current relative to neutral, in the neutral head's own frame.
    public func relative(_ current: simd_quatf) -> simd_quatf {
        simd_normalize(neutral.inverse * current)
    }
}
