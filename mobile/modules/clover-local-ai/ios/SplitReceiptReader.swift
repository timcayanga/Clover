import Foundation
import CryptoKit
import CoreImage
import ImageIO
import Vision

private enum ReceiptReadError: Error { case invalidPhoto }

enum SplitReceiptReader {
  // Vision can return a description and its price as separate observations.
  // Group their printed baselines without modifying the original observations.
  private static func rows(_ observations: [VNRecognizedTextObservation]) -> [[String: Any]] {
    struct Cell { let text: String; let box: CGRect; let baseline: CGFloat }
    let slopes = observations.compactMap { o -> CGFloat? in
      let dx = o.topRight.x - o.topLeft.x
      guard dx > 0.08 else { return nil }
      let slope = (o.topRight.y - o.topLeft.y) / dx
      return abs(slope) < 0.35 ? slope : nil
    }.sorted()
    guard !slopes.isEmpty else { return [] }
    let slope = slopes[slopes.count / 2]
    let cells = observations.compactMap { o -> Cell? in
      guard let text = o.topCandidates(1).first?.string, !text.isEmpty else { return nil }
      return Cell(text: text, box: o.boundingBox, baseline: o.boundingBox.midY - slope * o.boundingBox.midX)
    }.sorted { $0.baseline > $1.baseline }
    var groups: [[Cell]] = []
    for cell in cells {
      if let i = groups.indices.last, let anchor = groups[i].first,
         abs(anchor.baseline - cell.baseline) < min(anchor.box.height, cell.box.height) * 0.46 {
        groups[i].append(cell)
      } else { groups.append([cell]) }
    }
    return groups.map { group in
      let ordered = group.sorted { $0.box.minX < $1.box.minX }
      let rect = ordered.reduce(CGRect.null) { $0.union($1.box) }
      return ["text": ordered.map { $0.text }.joined(separator: " "),
              "box": [rect.minX, 1 - rect.maxY, rect.maxX, 1 - rect.minY]]
    }
  }

  static func read(_ uri: String) throws -> [String: Any] {
    guard let url = URL(string: uri), url.isFileURL,
          let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
          (1...10 * 1024 * 1024).contains(size),
          let bytes = try? Data(contentsOf: url, options: .mappedIfSafe), bytes.count == size,
          let source = CGImageSourceCreateWithData(bytes as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 2400
          ] as CFDictionary) else { throw ReceiptReadError.invalidPhoto }
    let input = CIImage(cgImage: image)
    let context = CIContext()
    func read(_ filtered: CIImage) throws -> [String: Any] {
      guard let frame = context.createCGImage(filtered, from: input.extent) else {
        throw ReceiptReadError.invalidPhoto
      }
      let request = VNRecognizeTextRequest()
      request.recognitionLevel = .accurate
      request.recognitionLanguages = ["en-US"]
      request.usesLanguageCorrection = true
      try VNImageRequestHandler(cgImage: frame).perform([request])
      let observations = request.results ?? []
      guard observations.count <= 300 else { throw ReceiptReadError.invalidPhoto }
      let lines = observations.compactMap { observation -> [String: Any]? in
        guard let best = observation.topCandidates(1).first else { return nil }
        let box = observation.boundingBox
        return ["text": best.string, "confidence": best.confidence,
                "box": [box.minX, 1 - box.maxY, box.maxX, 1 - box.minY]]
      }
      let text = lines.compactMap { $0["text"] as? String }.joined(separator: "\n")
      guard text.utf16.count <= 40000 else { throw ReceiptReadError.invalidPhoto }
      return ["text": text, "opticalLines": lines, "wordRows": rows(observations),
              "pagesRead": 1, "totalPages": 1, "complete": !lines.isEmpty]
    }
    // Preserve faint digits at two spatial scales. The server checks printed
    // sums and dates before using these readings for an editable bill.
    let primary = try read(input.applyingFilter("CIUnsharpMask", parameters: [
      kCIInputRadiusKey: 3, kCIInputIntensityKey: 3
    ]))
    let contrast = input.applyingFilter("CIUnsharpMask", parameters: [
      kCIInputRadiusKey: 18, kCIInputIntensityKey: 3
    ]).applyingFilter("CIColorControls", parameters: [
      kCIInputSaturationKey: 0, kCIInputContrastKey: 1.4
    ])
    let witness = try read(contrast)
    let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    return ["primary": primary, "witness": witness, "sha256": hash]
  }
}
