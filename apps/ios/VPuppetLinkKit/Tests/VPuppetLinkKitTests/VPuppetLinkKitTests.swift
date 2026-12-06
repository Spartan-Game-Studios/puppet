import Foundation
import simd
import XCTest
@testable import VPuppetLinkKit

final class OSCTests: XCTestCase {
    func testMessageEncoding() {
        let d = OSCMessage("/a", [.int(1), .float(1), .string("hi")]).encoded()
        let expected: [UInt8] = [
            0x2F, 0x61, 0, 0, // "/a" padded
            0x2C, 0x69, 0x66, 0x73, 0, 0, 0, 0, // ",ifs" padded
            0, 0, 0, 1, // int 1
            0x3F, 0x80, 0, 0, // float 1.0
            0x68, 0x69, 0, 0, // "hi"
        ]
        XCTAssertEqual(Array(d), expected)
    }

    func testStringOfFourBytesGetsAFullPad() {
        XCTAssertEqual(OSCMessage("/abc").encoded().count, 8 + 4) // "/abc" + 4 NULs, "," + 3 NULs
        XCTAssertEqual(Array(OSCMessage("/abc").encoded().prefix(8)), [0x2F, 0x61, 0x62, 0x63, 0, 0, 0, 0])
    }

    func testBundlesStayUnderTheLimitAndKeepOrder() {
        let msgs = (0..<60).map { OSCMessage("/VMC/Ext/Blend/Val", [.string("mouthStretchRight\($0)"), .float(0.5)]) }
        let bundles = OSC.bundles(msgs, maxBytes: 600)
        XCTAssertGreaterThan(bundles.count, 1)
        for b in bundles {
            XCTAssertLessThanOrEqual(b.count, 600)
            XCTAssertEqual(Array(b.prefix(8)), Array("#bundle\0".utf8))
        }
        let total = bundles.reduce(0) { $0 + $1.count - 16 }
        XCTAssertEqual(total, msgs.reduce(0) { $0 + $1.encoded().count + 4 })
    }
}

final class VMCTests: XCTestCase {
    func testArkitRawNames() {
        XCTAssertEqual(arkitName(fromRaw: "eyeBlink_L"), "eyeBlinkLeft")
        XCTAssertEqual(arkitName(fromRaw: "mouthSmile_R"), "mouthSmileRight")
        XCTAssertEqual(arkitName(fromRaw: "jawOpen"), "jawOpen")
        XCTAssertEqual(arkitNames.count, 52)
    }

    /// VPuppet reads a bone back with fromUnityRotation: (x, -y, -z, w).
    func testUnityConversionInvertsVPuppetsReader() {
        let q = simd_normalize(simd_quatf(angle: 0.7, axis: simd_normalize([0.3, 1, -0.2])))
        let (x, y, z, w) = VMC.toUnity(q)
        let back = simd_quatf(ix: x, iy: -y, iz: -z, r: w)
        XCTAssertEqual(back.vector.x, q.vector.x, accuracy: 1e-6)
        XCTAssertEqual(back.vector.y, q.vector.y, accuracy: 1e-6)
        XCTAssertEqual(back.vector.z, q.vector.z, accuracy: 1e-6)
        XCTAssertEqual(back.vector.w, q.vector.w, accuracy: 1e-6)
    }

    func testNeckAndHeadComposeToTheWholeRotation() {
        let q = simd_quatf(angle: 0.6, axis: [0, 1, 0])
        let both = VMC.fraction(q, VMC.neckShare) * VMC.fraction(q, 1 - VMC.neckShare)
        XCTAssertEqual(both.angle, q.angle, accuracy: 1e-5)
        // A rotation written with a negative w still splits the short way.
        let neg = simd_quatf(vector: -q.vector)
        XCTAssertEqual(VMC.fraction(neg, 0.5).angle, 0.3, accuracy: 1e-5)
    }

    func testOneSampleIsWholeAndUnderTheMTU() {
        let dgrams = VMC.datagrams(for: SyntheticFace.sample(at: 1.234))
        XCTAssertGreaterThan(dgrams.count, 1)
        for d in dgrams { XCTAssertLessThanOrEqual(d.count, VMC.maxDatagram) }
        let msgs = VMC.messages(for: SyntheticFace.sample(at: 1.234))
        XCTAssertEqual(msgs.last?.address, "/VMC/Ext/Blend/Apply")
        XCTAssertEqual(msgs.filter { $0.address == "/VMC/Ext/Blend/Val" }.count, 52)
        XCTAssertEqual(msgs.filter { $0.address == "/VMC/Ext/Bone/Pos" }.compactMap { m -> String? in
            if case .string(let s) = m.args[0] { return s }
            return nil
        }, ["Neck", "Head"])
    }

    func testBlendshapesAreClamped() {
        var s = SyntheticFace.sample(at: 0)
        s.blendshapes["jawOpen"] = 1.7
        s.blendshapes["mouthClose"] = -0.2
        let vals = Dictionary(uniqueKeysWithValues: VMC.messages(for: s).compactMap { m -> (String, Float)? in
            guard m.address == "/VMC/Ext/Blend/Val", case .string(let n) = m.args[0], case .float(let v) = m.args[1] else { return nil }
            return (n, v)
        })
        XCTAssertEqual(vals["jawOpen"], 1)
        XCTAssertEqual(vals["mouthClose"], 0)
    }
}

final class SyntheticFaceTests: XCTestCase {
    func testDeterministicAndInRange() {
        for t in stride(from: 0.0, to: 20, by: 0.37) {
            let a = SyntheticFace.sample(at: t), b = SyntheticFace.sample(at: t)
            XCTAssertEqual(a, b)
            XCTAssertEqual(a.blendshapes.count, 52)
            for (_, v) in a.blendshapes { XCTAssert((0...1).contains(v)) }
            XCTAssertLessThan(a.head.angle, 30 * .pi / 180)
        }
    }

    func testBlinksAndTurns() {
        XCTAssertGreaterThan(SyntheticFace.sample(at: 3.5 + 0.125).blendshapes["eyeBlinkLeft"]!, 0.9)
        XCTAssertEqual(SyntheticFace.sample(at: 2).blendshapes["eyeBlinkLeft"]!, 0)
        // A quarter of the yaw period: turned to the face's own left (+X).
        let fwd = SyntheticFace.sample(at: 7.0 / 4).head.act([0, 0, 1])
        XCTAssertGreaterThan(fwd.x, 0.3)
    }
}

final class CalibrationTests: XCTestCase {
    func testRotationFromTransformAndRecenter() {
        let tilt = simd_quatf(angle: 0.3, axis: [1, 0, 0])
        let turn = simd_quatf(angle: 0.4, axis: [0, 1, 0])
        var m = simd_float4x4(tilt * turn)
        m.columns.3 = [0.1, 0.2, -0.4, 1]
        let q = HeadCalibration.rotation(of: m)
        XCTAssertEqual(abs(simd_dot(q.vector, (tilt * turn).vector)), 1, accuracy: 1e-5)
        var c = HeadCalibration()
        c.recenter(tilt)
        let rel = c.relative(tilt * turn)
        XCTAssertEqual(abs(simd_dot(rel.vector, turn.vector)), 1, accuracy: 1e-5)
    }
}
