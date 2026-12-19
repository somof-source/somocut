// 카드(둥근 사각형) PNG — one thing 박스처럼 '어두운 반투명 채움 + 채널색 테두리 + 은은한 빛번짐' 판을 그림으로 만든다.
// 편집기 글씨 배경(bg.box)은 글씨 한 덩어리만 감싸서, 색·크기가 다른 여러 줄을 한 판에 담을 때 이 그림을 깐다.
// 컴파일: swiftc -O tools/card.swift -o /tmp/card
// 사용:   card <출력.png> <폭> <높이> [radius=36] [fill=#121413] [fillOpacity=0.86] [stroke=#4ade3c] [strokeWidth=7] [glow=18] [dash=""]
//   radius = 폭/2 이면 원판. dash = "선,틈"(px) 점선 테두리 — 돌리면(이미지 spin) 빙글빙글 도는 타이머 테두리
//   폭·높이 = 판 자체 크기(px, 1080p 화면 기준). 빛번짐이 잘리지 않게 사방에 glow 만큼 여백을 더 둔 그림이 나온다.
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let a = CommandLine.arguments
guard a.count >= 4 else { print("사용: card <출력.png> <폭> <높이> [radius] [fill] [fillOpacity] [stroke] [strokeWidth] [glow]"); exit(1) }
func arg(_ i: Int, _ d: String) -> String { a.count > i ? a[i] : d }
func color(_ hex: String, _ alpha: CGFloat = 1) -> CGColor {
  let v = Int(hex.replacingOccurrences(of: "#", with: ""), radix: 16) ?? 0
  return CGColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: alpha)
}
let w = CGFloat(Double(a[2])!), h = CGFloat(Double(a[3])!)
let radius = CGFloat(Double(arg(4, "36"))!), fill = arg(5, "#121413"), fillOpacity = CGFloat(Double(arg(6, "0.86"))!)
let stroke = arg(7, "#4ade3c"), strokeWidth = CGFloat(Double(arg(8, "7"))!), glow = CGFloat(Double(arg(9, "18"))!)
let dash = arg(10, "").split(separator: ",").compactMap { Double($0) }.map { CGFloat($0) }
let m = glow + strokeWidth
let W = Int(w + 2 * m), H = Int(h + 2 * m)
let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
let rect = CGRect(x: m, y: m, width: w, height: h)
let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
// 채움
ctx.addPath(path); ctx.setFillColor(color(fill, fillOpacity)); ctx.fillPath()
// 테두리 + 빛번짐(같은 색 그림자)
ctx.saveGState()
if glow > 0 { ctx.setShadow(offset: .zero, blur: glow, color: color(stroke, 0.75)) }
if !dash.isEmpty { ctx.setLineDash(phase: 0, lengths: dash); ctx.setLineCap(.round) }
ctx.addPath(path); ctx.setStrokeColor(color(stroke)); ctx.setLineWidth(strokeWidth); ctx.strokePath()
ctx.restoreGState()
let img = ctx.makeImage()!
let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[1]) as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dst, img, nil)
CGImageDestinationFinalize(dst)
print("\(W)x\(H)")
