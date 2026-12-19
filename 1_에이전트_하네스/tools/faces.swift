// 얼굴 찾기 — 맥 Vision 으로 얼굴 위치·고개 각도·품질을 재고, 사람만 남긴 누끼를 만든다.
// 컴파일: swiftc -O tools/faces.swift -o /tmp/faces  (아이폰 HDR 원본 말고 편집기 SDR 사본에서 뽑은 프레임을 넣는다)
// 사용:
//   swift faces.swift detect <이미지들...>          → 한 줄에 하나씩 JSON (얼굴 상자·yaw·pitch·roll·품질)
//   swift faces.swift cutout <입력> <출력.png>     → 전경(사물 포함)만 남기고 배경 투명 (Vision 전경 마스크)
//   swift faces.swift person <입력> <출력.png>     → 사람만 남기고 배경 투명 (Vision 인물 분리, 정밀)
import Foundation
import Vision
import CoreImage
import ImageIO
import UniformTypeIdentifiers

func cgImage(_ path: String) -> CGImage? {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
  return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

let args = CommandLine.arguments
if args.count < 3 { print("usage"); exit(1) }

if args[1] == "detect" {
  for path in args[2...] {
    guard let img = cgImage(path) else { continue }
    let h = VNImageRequestHandler(cgImage: img, options: [:])
    let rect = VNDetectFaceRectanglesRequest()
    rect.revision = VNDetectFaceRectanglesRequestRevision3
    try? h.perform([rect])
    let faces = rect.results ?? []
    let q = VNDetectFaceCaptureQualityRequest()
    q.inputFaceObservations = faces
    try? h.perform([q])
    var out: [[String: Any]] = []
    for f in (q.results ?? faces) {
      let b = f.boundingBox
      out.append(["x": b.origin.x, "y": 1 - b.origin.y - b.height, "w": b.width, "h": b.height,
                  "yaw": (f.yaw?.doubleValue ?? 0) * 180 / .pi, "pitch": (f.pitch?.doubleValue ?? 0) * 180 / .pi,
                  "roll": (f.roll?.doubleValue ?? 0) * 180 / .pi, "q": f.faceCaptureQuality ?? -1])
    }
    let obj: [String: Any] = ["file": path, "W": img.width, "H": img.height, "faces": out]
    let data = try! JSONSerialization.data(withJSONObject: obj)
    print(String(data: data, encoding: .utf8)!)
  }
} else if args[1] == "cutout" {
  guard let img = cgImage(args[2]) else { print("no image"); exit(1) }
  let h = VNImageRequestHandler(cgImage: img, options: [:])
  let req = VNGenerateForegroundInstanceMaskRequest()
  try h.perform([req])
  guard let r = req.results?.first else { print("no subject"); exit(2) }
  let buf = try r.generateMaskedImage(ofInstances: r.allInstances, from: h, croppedToInstancesExtent: false)
  let ci = CIImage(cvPixelBuffer: buf)
  let ctx = CIContext()
  guard let cs = CGColorSpace(name: CGColorSpace.sRGB) else { exit(3) }
  try ctx.writePNGRepresentation(of: ci, to: URL(fileURLWithPath: args[3]), format: .RGBA8, colorSpace: cs)
  print("ok")
}
else if args[1] == "person" {
  guard let img = cgImage(args[2]) else { print("no image"); exit(1) }
  let h = VNImageRequestHandler(cgImage: img, options: [:])
  let req = VNGeneratePersonSegmentationRequest()
  req.qualityLevel = .accurate
  req.outputPixelFormat = kCVPixelFormatType_OneComponent8
  try h.perform([req])
  guard let mask = req.results?.first?.pixelBuffer else { print("no person"); exit(2) }
  let src = CIImage(cgImage: img)
  var m = CIImage(cvPixelBuffer: mask)
  m = m.transformed(by: CGAffineTransform(scaleX: src.extent.width / m.extent.width, y: src.extent.height / m.extent.height))
  let out = src.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: m])
  let ctx = CIContext()
  guard let cs = CGColorSpace(name: CGColorSpace.sRGB) else { exit(3) }
  try ctx.writePNGRepresentation(of: out.cropped(to: src.extent), to: URL(fileURLWithPath: args[3]), format: .RGBA8, colorSpace: cs)
  print("ok")
}
