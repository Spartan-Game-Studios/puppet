import Foundation
import simd

/// A scripted face for testing without a TrueDepth camera (the iOS Simulator
/// has none): deterministic in time, so the same `t` always gives the same sample.
///
/// - Blinks every 3.5 s (0.25 s each), both eyes.
/// - Talks: jawOpen in syllable bursts for 3 s of every 5.
/// - Smiles slowly (mouthSmileLeft/Right, 0...0.8, 8 s period).
/// - Looks left and right (eyeLook*, 6 s period), brows up at the far ends.
/// - Head: yaw ±25° (7 s), pitch ±10° (5 s), roll ±8° (11 s).
public enum SyntheticFace {
    public static func sample(at t: Double) -> FaceSample {
        var b: [String: Float] = [:]
        for n in arkitNames { b[n] = 0 }

        let blinkPhase = t.truncatingRemainder(dividingBy: 3.5)
        let blink: Float = blinkPhase < 0.25 ? Float(sin(blinkPhase / 0.25 * .pi)) : 0
        b["eyeBlinkLeft"] = blink
        b["eyeBlinkRight"] = blink

        let talking = t.truncatingRemainder(dividingBy: 5) < 3
        b["jawOpen"] = talking ? Float(max(0, sin(t * 2 * .pi * 4))) * 0.6 : 0

        let smile = Float(0.4 - 0.4 * cos(t * 2 * .pi / 8))
        b["mouthSmileLeft"] = smile
        b["mouthSmileRight"] = smile

        // Gaze: +look = toward the face's own left (eyeLookOutLeft + eyeLookInRight).
        let look = Float(sin(t * 2 * .pi / 6))
        b["eyeLookOutLeft"] = max(0, look)
        b["eyeLookInRight"] = max(0, look)
        b["eyeLookInLeft"] = max(0, -look)
        b["eyeLookOutRight"] = max(0, -look)
        b["browInnerUp"] = max(0, abs(look) - 0.7) / 0.3 * 0.6

        let deg = Float.pi / 180
        let yaw = Float(sin(t * 2 * .pi / 7)) * 25 * deg // + = to the face's own left
        let pitch = Float(sin(t * 2 * .pi / 5)) * 10 * deg // + = nod down (about +X)
        let roll = Float(sin(t * 2 * .pi / 11)) * 8 * deg
        let head = simd_quatf(angle: yaw, axis: [0, 1, 0]) * simd_quatf(angle: pitch, axis: [1, 0, 0]) * simd_quatf(angle: roll, axis: [0, 0, 1])
        return FaceSample(blendshapes: b, head: simd_normalize(head), time: t)
    }
}
