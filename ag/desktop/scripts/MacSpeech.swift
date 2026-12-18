// System voices only. AVSpeechSynthesizer.write renders buffers without a
// playback device. DSH owns playback, previews, cancellation and the UI.
import Foundation
import AVFoundation

let output = FileHandle.standardOutput
let installed = AVSpeechSynthesisVoice.speechVoices().sorted { $0.identifier < $1.identifier }
var voices = [String: AVSpeechSynthesisVoice]()
for item in installed {
    let base = "\(item.name) · \(item.language)"
    let key = voices[base] == nil ? base : "\(base) (\(item.quality.rawValue))"
    if !key.contains(where: { $0.isNewline || $0 == "\t" }) { voices[key] = item }
}
if CommandLine.arguments.dropFirst().elementsEqual(["--voices"]) {
    for key in voices.keys.sorted() {
        if let voice = voices[key] { print("\(voice.language)\t\(key)") }
    }
    exit(0)
}
guard CommandLine.arguments.count == 1 else { exit(2) }
let request = FileHandle.standardInput.readDataToEndOfFile()
guard (6...16388).contains(request.count),
      request.withUnsafeBytes({ $0.loadUnaligned(as: UInt32.self).littleEndian }) == request.count-4,
      let data = String(data:request.dropFirst(4), encoding:.utf8),
      let line = data.firstIndex(of:"\n"),
      let voice = voices[String(data[..<line])] else { exit(2) }
let text = String(data[data.index(after:line)...])
guard !text.isEmpty && text.utf16.count <= 1600 else { exit(2) }
let utterance = AVSpeechUtterance(string:text)
utterance.voice = voice
let speech = AVSpeechSynthesizer()
guard let target = AVAudioFormat(commonFormat:.pcmFormatInt16, sampleRate:24000, channels:1, interleaved:false) else { exit(3) }
var converter: AVAudioConverter?
var sent = 0
speech.write(utterance) { audio in
    guard let audio = audio as? AVAudioPCMBuffer else { exit(3) }
    if audio.frameLength == 0 { exit(sent > 0 ? 0 : 4) }
    if converter == nil { converter = AVAudioConverter(from:audio.format, to:target) }
    guard let convert = converter, convert.inputFormat == audio.format else { exit(3) }
    let count = ceil(Double(audio.frameLength)*target.sampleRate/audio.format.sampleRate)+128
    guard count < 8_000_000,
          let samples = AVAudioPCMBuffer(pcmFormat:target, frameCapacity:AVAudioFrameCount(count)) else { exit(3) }
    var used = false
    var error: NSError?
    let status = convert.convert(to:samples, error:&error) { _,phase in
        if used { phase.pointee = .noDataNow; return nil }
        used = true
        phase.pointee = .haveData
        return audio
    }
    guard status != .error, error == nil, let channel = samples.int16ChannelData?[0] else { exit(3) }
    let size = Int(samples.frameLength)*2
    sent += size
    if sent > 64_000_000 { exit(4) }
    output.write(Data(bytes:channel, count:size))
}
DispatchQueue.main.asyncAfter(deadline:.now()+55) { exit(5) }
RunLoop.main.run()
