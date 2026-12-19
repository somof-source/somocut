// 얼굴에 탈 씌우기 — 프레임마다 얼굴을 찾아(맥 Vision) 탈 그림을 따라 붙인 영상을 굽는다. 얼굴 노출을 원치 않는 출연자용.
//   facemask <영상> <출력.mp4(소리 없음)> <설정.json>      tools/facemask.mjs 가 부른다
//   설정: { faces:[{at:초, png:경로}], width:얼굴 폭 대비 탈 머리 폭, head:[x0,y0,x1,y1] 탈 그림에서 머리 부분(귀 제외, 0~1), dy:위로 올림(얼굴 높이 대비) }
// 탈을 영상에 굽는 이유: 따로 얹은 그림은 컷을 옮기거나 트랙을 숨기면 얼굴이 드러난다. 구운 파일을 쓰면 그럴 수가 없다.
// 끝나면 모든 프레임에서 찾은 얼굴 상자(여유 12%)가 탈 머리 안에 들어왔는지 검사해 JSON 으로 낸다.
import AVFoundation
import CoreImage
import Vision
import Foundation

struct Conf: Decodable { struct F: Decodable { let at: Double; let png: String }; let faces: [F]; let width: Double; let head: [Double]; let dy: Double }
func fail(_ s: String) -> Never { FileHandle.standardError.write((s + "\n").data(using: .utf8)!); exit(1) }
let a = CommandLine.arguments
guard a.count >= 4 else { fail("사용법: facemask <영상> <출력> <설정.json>") }
let conf = try JSONDecoder().decode(Conf.self, from: Data(contentsOf: URL(fileURLWithPath: a[3])))
let asset = AVURLAsset(url: URL(fileURLWithPath: a[1]))
guard let track = asset.tracks(withMediaType: .video).first else { fail("영상 트랙 없음") }
let size = track.naturalSize, W = Double(size.width), H = Double(size.height)

func reader() throws -> (AVAssetReader, AVAssetReaderTrackOutput) {
    let r = try AVAssetReader(asset: asset)
    let o = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
    o.alwaysCopiesSampleData = false; r.add(o); r.startReading(); return (r, o)
}
// ── 1) 얼굴 찾기: [가운데 x, 가운데 y(아래가 0), 폭, 높이, 기울기]
var raw: [[Double]?] = [], times: [Double] = []
do {
    let (_, o) = try reader()
    while let s = o.copyNextSampleBuffer() {
        autoreleasepool {
            guard let pb = CMSampleBufferGetImageBuffer(s) else { return }
            let q = VNDetectFaceRectanglesRequest(); q.revision = VNDetectFaceRectanglesRequestRevision3
            try? VNImageRequestHandler(cvPixelBuffer: pb, options: [:]).perform([q])
            let f = (q.results ?? []).filter { $0.confidence > 0.4 }.max { $0.boundingBox.width < $1.boundingBox.width }
            times.append(CMSampleBufferGetPresentationTimeStamp(s).seconds)
            raw.append(f.map { [Double($0.boundingBox.midX) * W, Double($0.boundingBox.midY) * H, Double($0.boundingBox.width) * W, Double($0.boundingBox.height) * H, $0.roll?.doubleValue ?? 0] })
        }
    }
}
let n = raw.count, found = raw.compactMap { $0 }.count
guard found > n / 2 else { fail("얼굴을 절반도 못 찾음 (\(found)/\(n))") }
// 못 찾은 프레임은 앞뒤 값으로 잇는다
var box = [[Double]](repeating: [], count: n), last = -1, gap = 0, maxGap = 0
for i in 0..<n {
    if let r = raw[i] {
        if last < 0 { for k in 0...i { box[k] = r } } else { for k in (last + 1)...i { let t = Double(k - last) / Double(i - last); box[k] = zip(raw[last]!, r).map { $0 + ($1 - $0) * t } } }
        last = i; gap = 0
    } else { gap += 1; maxGap = max(maxGap, gap) }
}
for k in (last + 1)..<max(last + 1, n) { box[k] = raw[last]! }
// 부드럽게: 위치는 짧게(움직임을 놓치지 않게), 크기·기울기는 길게(숨쉬듯 커졌다 작아지지 않게). 앞뒤를 함께 봐서 늦게 따라가지 않는다
func smooth(_ c: Int, _ sigma: Double) -> [Double] {
    let r = Int(sigma * 3)
    return (0..<n).map { i in var s = 0.0, w = 0.0; for j in max(0, i - r)...min(n - 1, i + r) { let g = exp(-pow(Double(j - i) / sigma, 2) / 2); s += box[j][c] * g; w += g }; return s / w }
}
let X = smooth(0, 3), Y = smooth(1, 3), FW = smooth(2, 18), FH = smooth(3, 18), R = smooth(4, 6)

// ── 2) 탈 얹어 굽기
let masks: [(Double, CIImage)] = conf.faces.map { f in
    guard let im = CIImage(contentsOf: URL(fileURLWithPath: f.png), options: [.colorSpace: NSNull()]) else { fail("탈 그림을 못 읽음: \(f.png)") }
    return (f.at, im)
}.sorted { $0.0 < $1.0 }
let ctx = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull()])
let out = URL(fileURLWithPath: a[2]); try? FileManager.default.removeItem(at: out)
let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: Int(W), AVVideoHeightKey: Int(H),
    AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2, AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2, AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2],
    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 24_000_000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel]])
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: Int(W), kCVPixelBufferHeightKey as String: Int(H)])
writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)

let hd = conf.head, hw = hd[2] - hd[0], hh = hd[3] - hd[1], hcx = (hd[0] + hd[2]) / 2, hcy = 1 - (hd[1] + hd[3]) / 2 // 그림 좌표(아래가 0)
var leaks: [Double] = [], i = 0, tight = 9.0
let (_, o2) = try reader()
while let s = o2.copyNextSampleBuffer() {
    autoreleasepool {
        guard let pb = CMSampleBufferGetImageBuffer(s), i < n else { return }
        let t = times[i], cur = masks.last { $0.0 <= t } ?? masks[0], im = cur.1, iw = Double(im.extent.width), ih = Double(im.extent.height)
        // 표정이 바뀌는 순간 0.3초 동안 살짝 통 (1 → 1.07 → 1)
        let e = t - cur.0, pop = cur.0 > 0 && e < 0.3 ? 1 + 0.07 * sin(.pi * e / 0.3) : 1
        let headW = FW[i] * conf.width, k = headW / (hw * iw) * pop, cy = Y[i] + conf.dy * FH[i]
        let m = CGAffineTransform(translationX: -hcx * iw, y: -hcy * ih).concatenating(CGAffineTransform(scaleX: k, y: k))
            .concatenating(CGAffineTransform(rotationAngle: -R[i])).concatenating(CGAffineTransform(translationX: X[i], y: cy))
        let bg = CIImage(cvPixelBuffer: pb, options: [.colorSpace: NSNull()])
        let res = im.transformed(by: m, highQualityDownsample: true).composited(over: bg).cropped(to: bg.extent)
        var dst: CVPixelBuffer?; CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &dst)
        ctx.render(res, to: dst!, bounds: bg.extent, colorSpace: nil)
        while !input.isReadyForMoreMediaData { usleep(1000) }
        adaptor.append(dst!, withPresentationTime: CMSampleBufferGetPresentationTimeStamp(s))
        // 검사: 이 프레임에서 실제로 찾은 얼굴 상자(여유 12%) 네 귀퉁이와 변 가운데가 탈 머리 타원 안인가
        if let r = raw[i] {
            var worst = 0.0
            for (px, py) in [(-1.0, -1.0), (1, -1), (-1, 1), (1, 1), (0, -1), (0, 1), (-1, 0), (1, 0)] {
                let corner = px != 0 && py != 0 ? 0.8 : 1.0 // 얼굴은 둥글다 — 상자 귀퉁이는 0.8 안쪽까지
                let wx = r[0] + px * r[2] / 2 * 1.12 * corner - X[i], wy = r[1] + py * r[3] / 2 * 1.12 * corner - cy
                let c = cos(R[i]), d = sin(R[i]), ux = wx * c - wy * d, uy = wx * d + wy * c
                worst = max(worst, pow(ux / (hw * iw * k / 2), 2) + pow(uy / (hh * ih * k / 2), 2))
            }
            tight = min(tight, 1 - worst.squareRoot()); if worst > 1 { leaks.append(t) }
        }
        i += 1
    }
}
input.markAsFinished(); let sem = DispatchSemaphore(value: 0); writer.finishWriting { sem.signal() }; sem.wait()
guard writer.status == .completed else { fail("굽기 실패: \(String(describing: writer.error))") }
let rep: [String: Any] = ["frames": n, "found": found, "longestGapFrames": maxGap, "leaks": leaks.map { ($0 * 100).rounded() / 100 }, "minMargin": (tight * 1000).rounded() / 1000]
print(String(data: try JSONSerialization.data(withJSONObject: rep), encoding: .utf8)!)
