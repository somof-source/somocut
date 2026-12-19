// 울림 제거 — 맥에 들어 있는 목소리 분리(AUSoundIsolation, 고음질 모델)를 파일째 돌린다. 인터넷·외부 서비스 없음.
//   dereverb <입력.wav> <출력.wav>   (출력 = 목소리만 100%, 길이·시각은 입력과 같음. 원본 섞기는 dereverb.mjs 가 한다)
// 이 모델은 결과를 약 0.13초 늦게 내놓는다. 그대로 쓰면 입모양과 어긋나므로, 앞에 짧은 '삑' 신호를 붙여 돌린 뒤가 아니라
// 입력과 출력의 말 시작(음량이 솟는 순간)을 맞대어 실제 지연을 재고 그만큼 앞당겨 쓴다. 못 재면 실패로 끝낸다(어긋난 소리를 내보내지 않게).
import AVFoundation
import AudioToolbox

func fail(_ s: String) -> Never { FileHandle.standardError.write((s + "\n").data(using: .utf8)!); exit(1) }
let a = CommandLine.arguments
guard a.count >= 3 else { fail("사용법: dereverb <입력.wav> <출력.wav>") }
guard #available(macOS 15.0, *) else { fail("울림 제거는 macOS 15 이상에서만 됩니다") }

let inFile = try AVAudioFile(forReading: URL(fileURLWithPath: a[1]))
let fmt = inFile.processingFormat, total = Int(inFile.length), sr = fmt.sampleRate, chs = Int(fmt.channelCount)
let desc = AudioComponentDescription(componentType: kAudioUnitType_Effect, componentSubType: kAudioUnitSubType_AUSoundIsolation,
                                     componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0)
let fx = AVAudioUnitEffect(audioComponentDescription: desc), engine = AVAudioEngine(), player = AVAudioPlayerNode()
engine.attach(player); engine.attach(fx)
engine.connect(player, to: fx, format: fmt); engine.connect(fx, to: engine.mainMixerNode, format: fmt)
try engine.enableManualRenderingMode(.offline, format: fmt, maximumFrameCount: 4096)
for (p, v) in [(kAUSoundIsolationParam_WetDryMixPercent, Float(100)), (kAUSoundIsolationParam_SoundToIsolate, Float(kAUSoundIsolationSoundType_HighQualityVoice))] {
    if AudioUnitSetParameter(fx.audioUnit, p, kAudioUnitScope_Global, 0, v, 0) != 0 { fail("목소리 분리 설정 실패") }
}
try engine.start()
player.scheduleFile(inFile, at: nil); player.play()

// 뒤에 1초 더 돌려 늦게 나온 끝부분까지 받는다
var wet = [[Float]](repeating: [], count: chs)
for c in 0..<chs { wet[c].reserveCapacity(total + Int(sr)) }
let buf = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 4096)!
while wet[0].count < total + Int(sr) {
    guard try engine.renderOffline(4096, to: buf) == .success, buf.frameLength > 0 else { break }
    for c in 0..<chs { wet[c].append(contentsOf: UnsafeBufferPointer(start: buf.floatChannelData![c], count: Int(buf.frameLength))) }
}
engine.stop()

// ── 지연 재기: 1ms 칸마다 '5ms 전보다 얼마나 커졌나'를 입력·출력에서 뽑아 가장 잘 겹치는 어긋남(0~400ms)을 찾는다 (앞 5분이면 충분)
let src = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(min(total, Int(sr) * 300)))!
try AVAudioFile(forReading: URL(fileURLWithPath: a[1])).read(into: src, frameCount: src.frameCapacity)
func onsets(_ x: UnsafePointer<Float>, _ n: Int) -> [Float] {
    let h = Int(sr / 1000), m = n / h - 2
    if m < 10 { return [] }
    var e = [Float](repeating: 0, count: m)
    for i in 0..<m { var s: Float = 0; for k in 0..<(2 * h) { let v = x[i * h + k]; s += v * v }; e[i] = max(-60, 10 * log10(s / Float(2 * h) + 1e-12)) }
    return (0..<m).map { $0 < 5 ? 0 : max(0, e[$0] - e[$0 - 5]) }
}
let x = onsets(src.floatChannelData![0], Int(src.frameLength))
let y = wet[0].withUnsafeBufferPointer { onsets($0.baseAddress!, min($0.count, Int(src.frameLength) + Int(sr / 2))) }
var score = [Float](repeating: 0, count: 401)
for d in 0...400 {
    var s: Float = 0, p: Float = 0, q: Float = 0
    for i in 0..<x.count where i + d < y.count { s += x[i] * y[i + d]; p += x[i] * x[i]; q += y[i + d] * y[i + d] }
    score[d] = s / max(1e-6, (p * q).squareRoot())
}
let best = score.indices.max { score[$0] < score[$1] }!
guard score[best] > 0.15 else { fail("말소리를 못 찾아 시각을 맞출 수 없습니다 (겹침 \(score[best]))") }
let lag = best * Int(sr / 1000)

guard let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(total)) else { fail("메모리 부족") }
out.frameLength = AVAudioFrameCount(total)
for c in 0..<chs { let o = out.floatChannelData![c]; for i in 0..<total { o[i] = i + lag < wet[c].count ? wet[c][i + lag] : 0 } }
var f: AVAudioFile? = try AVAudioFile(forWriting: URL(fileURLWithPath: a[2]), settings: [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: sr, AVNumberOfChannelsKey: chs,
    AVLinearPCMBitDepthKey: 24, AVLinearPCMIsFloatKey: false], commonFormat: .pcmFormatFloat32, interleaved: false)
try f!.write(from: out); f = nil
print("{\"lagMs\":\(best),\"match\":\(score[best]),\"seconds\":\(Double(total) / sr)}")
