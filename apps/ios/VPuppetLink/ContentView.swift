import SwiftUI
import VPuppetLinkKit

struct ContentView: View {
    @EnvironmentObject var model: LinkModel

    var body: some View {
        NavigationStack {
            Form {
                Section("VPuppet") {
                    if model.found.isEmpty {
                        Text("Looking for VPuppet on this network…")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(model.found) { s in
                        Button {
                            model.choose(s)
                        } label: {
                            HStack {
                                Text(s.name)
                                Spacer()
                                if s.host == model.host && Int(s.port) == model.port { Image(systemName: "checkmark") }
                            }
                        }
                    }
                    TextField("Address", text: $model.host)
                        .keyboardType(.numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("Port", value: $model.port, format: .number.grouping(.never))
                        .keyboardType(.numberPad)
                }

                Section("Face") {
                    if model.trueDepth {
                        Toggle("Demo face (no camera)", isOn: $model.demoFace)
                            .disabled(model.streaming)
                    } else {
                        Text("No TrueDepth camera here: sending a demo face.")
                            .foregroundStyle(.secondary)
                    }
                    Button("Recenter head", action: model.recenter)
                        .disabled(!model.streaming || model.usesSyntheticFace)
                }

                Section {
                    Button(model.streaming ? "Stop" : "Start streaming", action: model.toggle)
                        .bold()
                    if model.streaming {
                        LabeledContent("Rate", value: "\(Int(model.rate.rounded())) /s")
                        LabeledContent("Head", value: String(format: "yaw %.0f°  pitch %.0f°  roll %.0f°", model.headDegrees.x, model.headDegrees.y, model.headDegrees.z))
                        ForEach(model.readout.keys.sorted(), id: \.self) { k in
                            LabeledContent(k) { ProgressView(value: Double(model.readout[k] ?? 0)).frame(width: 120) }
                        }
                    }
                    if let e = model.lastError {
                        Text(e).foregroundStyle(.red).font(.footnote)
                    }
                } footer: {
                    Text("In VPuppet: VMC window (N) → VMC IN → RECEIVE VMC, tick ALLOW OTHER DEVICES ON MY NETWORK, and set FACE and HEAD to VMC.")
                }
            }
            .navigationTitle("VPuppet Link")
        }
    }
}
