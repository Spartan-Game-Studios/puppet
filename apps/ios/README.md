# VPuppet Link (iPhone companion)

Streams the iPhone's TrueDepth face tracking to VPuppet over the local network:
the 52 ARKit blendshapes and the head rotation, at the camera rate (60 Hz). It
speaks **VMC**, so on the desktop it is just a VMC sender: VPuppet's VMC IN
receives it (`src-tauri/src/vmc_in.rs`, `src/vmc/vmcInput.ts`) and nothing else
in VPuppet is iPhone-specific.

```
iPhone (ARKit) ──VMC/OSC over UDP, Wi-Fi──▶ VPuppet VMC IN ──▶ FACE + HEAD regions
                └─ finds VPuppet by Bonjour (_vpuppet-vmc._udp)
```

| Path | What |
|---|---|
| `VPuppetLinkKit/` | Swift package, no ARKit: OSC encoding, the VMC frame, head calibration, the synthetic face, the UDP sender and the Bonjour browser. Tests run on macOS. |
| `VPuppetLinkKit/Sources/vpuppet-link-mock` | The app's stream without the app: `swift run vpuppet-link-mock [host] [port] [seconds] [hz]` |
| `VPuppetLink/` | The SwiftUI app: ARKit face source, synthetic face source, the screen |
| `VPuppetLink.xcodeproj` | Hand-written; the app folder is a synchronized group, so new files need no project edits |
| `Info.plist` | Only what the build settings can't say (`NSBonjourServices`) |

## What it sends (per sample)

One sample is split into bundles of at most 1200 bytes so nothing is IP-fragmented on Wi-Fi:

1. `/VMC/Ext/OK 1`, `/VMC/Ext/T <seconds>`
2. `/VMC/Ext/Bone/Pos` for `Neck` and `Head`: the head rotation relative to the neutral pose, split 40 / 60
   (as VPuppet splits the webcam head), in VMC's Unity convention. Positions are 0.
3. 52 × `/VMC/Ext/Blend/Val` under ARKit's standard names (`eyeBlinkLeft`, not ARKit's raw `eyeBlink_L`), clamped to 0…1
4. `/VMC/Ext/Blend/Apply`, last

Left and right are the user's own. VPuppet applies its MIRROR setting to all VMC input, the same way it mirrors
the webcam.

Head rotation: ARKit's face anchor frame is the avatar's frame (+Y up, +Z out of the face, +X the face's own
left), so the anchor's rotation relative to a neutral one is the head rotation as it is. The neutral is taken
on the first tracked frame and on **Recenter head**.

## On the desktop

VMC window (`N`) → VMC IN: tick RECEIVE VMC and ALLOW OTHER DEVICES ON MY NETWORK (only then does VPuppet
advertise itself over Bonjour; PHONES SEE shows the name), then PRESET → PHONE FACE (face and head from VMC,
the rest from the webcam). ARKit blendshapes from VMC replace the webcam face entirely, so they drive
perfect-sync and preset-only models alike, and the eyes follow `eyeLook*`.

## Testing without an iPhone

The iOS Simulator has no TrueDepth camera, so the app sends a scripted face there (blinks, talking, a smile,
glances, head turns; `SyntheticFace.swift`). On a phone, **Demo face** does the same.

```sh
swift test --package-path apps/ios/VPuppetLinkKit           # 11 tests
swift run --package-path apps/ios/VPuppetLinkKit vpuppet-link-mock 127.0.0.1 39539 30

# The app in the simulator (it finds a VPuppet on this Mac by Bonjour):
xcodebuild -project apps/ios/VPuppetLink.xcodeproj -scheme VPuppetLink \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath /tmp/vpl build
xcrun simctl boot 'iPhone 17 Pro'
xcrun simctl install booted /tmp/vpl/Build/Products/Debug-iphonesimulator/VPuppetLink.app
xcrun simctl launch booted com.spartangamestudios.vpuppet.link
```

Tested this way on 28 Nov 2026 (Xcode 26.6, iOS 26.5 simulator, a debug VPuppet): the app found "VPuppet on
<this Mac>" by itself, streamed at 61 samples/s, and a preset-only model (`test-assets/cc0/devil.vrm`) turned,
tilted and blinked.

## On a real iPhone (not yet tested)

- Needs a Face ID iPhone (TrueDepth). Open the project in Xcode, pick your device, and run: the team
  (`6A5655DK3W`) and automatic signing are set.
- First launch asks for the camera and for local network access. Both are needed.
- Things only hardware will show: ARKit's real rest values (a neutral face is not all zeros; VPuppet's face
  calibration doesn't apply to VMC input yet), how often Wi-Fi drops samples, whether 60 Hz holds when the
  phone gets warm, and whether the head direction feels right with MIRROR on and off.

## Not done yet

- App Store: icon, privacy manifest (`PrivacyInfo.xcprivacy`), store listing, TestFlight.
- Localization: the app's strings are English only (VPuppet ships en / ru / zh-CN / es).
- No camera preview or face mesh on the phone screen; no landscape.
- Head position (leaning in and out) and the eye transforms aren't sent; gaze comes from the `eyeLook*` shapes.
- No neutral-face calibration of the blendshapes on either side.
