// 把逐帧图和 wav 合成 H.264 + AAC 的 mp4：encode <帧目录> <wav> <输出.mp4> [fps]
import AVFoundation
import AppKit
let a = CommandLine.arguments, fps = Int32(a.count > 4 ? a[4] : "30")!, out = URL(fileURLWithPath: a[3])
let files = try! FileManager.default.contentsOfDirectory(atPath: a[1]).filter { $0.hasSuffix(".jpg") }.sorted()
try? FileManager.default.removeItem(at: out)
let w = try! AVAssetWriter(outputURL: out, fileType: .mp4); w.shouldOptimizeForNetworkUse = true
let vi = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 1920, AVVideoHeightKey: 1080,
  AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2, AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2, AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2],
  AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 16_000_000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel]])
let ad = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: vi, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: 1920, kCVPixelBufferHeightKey as String: 1080])
let ai = AVAssetWriterInput(mediaType: .audio, outputSettings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 192000])
w.add(vi); w.add(ai)
let asset = AVURLAsset(url: URL(fileURLWithPath: a[2])), rd = try! AVAssetReader(asset: asset)
let ro = AVAssetReaderTrackOutput(track: asset.tracks(withMediaType: .audio)[0], outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM]); rd.add(ro); rd.startReading()
w.startWriting(); w.startSession(atSourceTime: .zero)
let g = DispatchGroup(), cs = CGColorSpace(name: CGColorSpace.sRGB)!
g.enter(); var i = 0
vi.requestMediaDataWhenReady(on: DispatchQueue(label: "v")) { while vi.isReadyForMoreMediaData { if i == files.count { vi.markAsFinished(); g.leave(); return }
  autoreleasepool { let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: a[1] + "/" + files[i]) as CFURL, nil)!, im = CGImageSourceCreateImageAtIndex(src, 0, nil)!; var pb: CVPixelBuffer?; CVPixelBufferPoolCreatePixelBuffer(nil, ad.pixelBufferPool!, &pb); CVPixelBufferLockBaseAddress(pb!, [])
    let c = CGContext(data: CVPixelBufferGetBaseAddress(pb!), width: 1920, height: 1080, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pb!), space: cs, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    c.draw(im, in: CGRect(x: 0, y: 0, width: 1920, height: 1080)); CVPixelBufferUnlockBaseAddress(pb!, []); ad.append(pb!, withPresentationTime: CMTime(value: Int64(i), timescale: fps)); i += 1 } } }
g.enter()
ai.requestMediaDataWhenReady(on: DispatchQueue(label: "a")) { while ai.isReadyForMoreMediaData { if let s = ro.copyNextSampleBuffer() { ai.append(s) } else { ai.markAsFinished(); g.leave(); return } } }
g.wait(); let s = DispatchSemaphore(value: 0); w.finishWriting { s.signal() }; s.wait()
print(w.status == .completed ? "完成 \(files.count) 帧" : "失败 \(String(describing: w.error))"); exit(w.status == .completed ? 0 : 1)
