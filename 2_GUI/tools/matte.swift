// 인물 마스크 — 맥 Vision 인물 분리로 프레임마다 사람 영역(흰색)을 뽑는다. '인물 뒤로' 글씨(shared/behind.mjs)용.
// 표준 입력으로 rgb24 원시 프레임(W×H)을 받아, 같은 크기 gray8 마스크 프레임을 표준 출력으로 낸다 (ffmpeg 파이프 사이에 끼워 쓴다).
// 컴파일: swiftc -O tools/matte.swift -o <cache>/matte-bin   (server.mjs 가 처음 쓸 때 컴파일한다)
// 사용:   ffmpeg … -f rawvideo -pix_fmt rgb24 - | matte-bin W H | ffmpeg -f rawvideo -pix_fmt gray -s WxH -i - …
import Foundation
import Vision
import CoreImage
import CoreVideo

let a = CommandLine.arguments
guard a.count >= 3, let W = Int(a[1]), let H = Int(a[2]) else { FileHandle.standardError.write("사용: matte W H\n".data(using: .utf8)!); exit(1) }
let frameBytes = W * H * 3
let input = FileHandle.standardInput, output = FileHandle.standardOutput
let ctx = CIContext(options: [.workingColorSpace: NSNull()])
let req = VNGeneratePersonSegmentationRequest()
req.qualityLevel = .accurate
req.outputPixelFormat = kCVPixelFormatType_OneComponent8
var gray = [UInt8](repeating: 0, count: W * H)
var n = 0

func readFrame() -> Data? {
  var buf = Data()
  while buf.count < frameBytes {
    let chunk = input.readData(ofLength: frameBytes - buf.count)
    if chunk.isEmpty { return nil }
    buf.append(chunk)
  }
  return buf
}

while let frame = readFrame() {
  // rgb24 → CGImage
  let provider = CGDataProvider(data: frame as CFData)!
  let cg = CGImage(width: W, height: H, bitsPerComponent: 8, bitsPerPixel: 24, bytesPerRow: W * 3, space: CGColorSpaceCreateDeviceRGB(),
                   bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
  var ok = false
  if (try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])) != nil, let pb = req.results?.first?.pixelBuffer {
    // 마스크(작은 해상도) → 프레임 크기로 늘려 gray8 로
    var m = CIImage(cvPixelBuffer: pb)
    m = m.transformed(by: CGAffineTransform(scaleX: CGFloat(W) / m.extent.width, y: CGFloat(H) / m.extent.height))
    gray.withUnsafeMutableBytes { p in
      ctx.render(m, toBitmap: p.baseAddress!, rowBytes: W, bounds: CGRect(x: 0, y: 0, width: W, height: H), format: .L8, colorSpace: nil)
    }
    ok = true
  }
  if !ok { for i in 0..<gray.count { gray[i] = 0 } } // 사람을 못 찾은 프레임 = 글씨를 가리지 않음
  output.write(Data(gray))
  n += 1
}
FileHandle.standardError.write("마스크 \(n)프레임\n".data(using: .utf8)!)
