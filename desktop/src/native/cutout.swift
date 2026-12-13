// notch-cutout: cuts the subject (people, animals, objects) out of a photo with Apple's Vision framework and saves
// it as a PNG with a transparent background. Used by the remove_background tool on Macs (macOS 14 or later).
//
//   notch-cutout <input image> <output.png> [--crop]
//
// --crop trims the result to the subject. Prints {"width":..,"height":..,"subjects":..} on success.
// Exit codes: 0 done, 2 no subject found, 3 macOS too old, 1 any other error (message on stderr).
// Build: scripts/build-native.sh (swiftc -O, Command Line Tools are enough). Vision runs on-device and needs
// no permission.
import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import Vision

func fail(_ message: String, _ code: Int32 = 1) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(code)
}

let args = Array(CommandLine.arguments.dropFirst())
let paths = args.filter { !$0.hasPrefix("--") }
let crop = args.contains("--crop")
guard paths.count == 2 else { fail("usage: notch-cutout <input image> <output.png> [--crop]", 64) }
let inURL = URL(fileURLWithPath: paths[0])
let outURL = URL(fileURLWithPath: paths[1])

@available(macOS 14.0, *)
func cutOut() {
    // Upright (EXIF orientation applied), so the mask and the output line up with what he sees
    guard let image = CIImage(contentsOf: inURL, options: [.applyOrientationProperty: true]) else {
        fail("Could not open \(inURL.lastPathComponent) as an image.")
    }
    let extent = image.extent.integral
    guard extent.width >= 16, extent.height >= 16 else { fail("The image is too small.") }

    let request = VNGenerateForegroundInstanceMaskRequest()
    let handler = VNImageRequestHandler(ciImage: image, options: [:])
    do {
        try handler.perform([request])
    } catch {
        fail("Vision could not process the image: \(error.localizedDescription)")
    }
    guard let result = request.results?.first, !result.allInstances.isEmpty else {
        fail("No clear subject (person, animal or object) found in the photo.", 2)
    }

    let maskBuffer: CVPixelBuffer
    do {
        maskBuffer = try result.generateScaledMaskForImage(forInstances: result.allInstances, from: handler)
    } catch {
        fail("Vision could not make the mask: \(error.localizedDescription)")
    }

    var mask = CIImage(cvPixelBuffer: maskBuffer)
    // The scaled mask matches the image's pixel size; make sure it sits on the same extent
    if mask.extent != image.extent {
        mask = mask.transformed(by: CGAffineTransform(scaleX: image.extent.width / mask.extent.width,
                                                      y: image.extent.height / mask.extent.height))
            .transformed(by: CGAffineTransform(translationX: image.extent.minX, y: image.extent.minY))
    }

    let blend = CIFilter.blendWithMask()
    blend.inputImage = image
    blend.backgroundImage = CIImage.empty()
    blend.maskImage = mask
    guard var output = blend.outputImage?.cropped(to: extent) else { fail("Could not apply the mask.") }

    if crop {
        // Bounding box of the mask (alpha > ~2%), so the PNG is trimmed to the subject
        let context = CIContext(options: [.workingColorSpace: NSNull()])
        let w = Int(mask.extent.width), h = Int(mask.extent.height)
        var bytes = [UInt8](repeating: 0, count: w * h)
        context.render(mask, toBitmap: &bytes, rowBytes: w, bounds: mask.extent, format: .L8, colorSpace: nil)
        var minX = w, minY = h, maxX = -1, maxY = -1
        for y in 0..<h {
            for x in 0..<w where bytes[y * w + x] > 5 {
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if y < minY { minY = y }
                if y > maxY { maxY = y }
            }
        }
        if maxX >= minX && maxY >= minY {
            // bitmap rows run top-down; Core Image's origin is bottom-left
            let box = CGRect(x: extent.minX + CGFloat(minX), y: extent.minY + CGFloat(h - 1 - maxY),
                             width: CGFloat(maxX - minX + 1), height: CGFloat(maxY - minY + 1))
            output = output.cropped(to: box)
            output = output.transformed(by: CGAffineTransform(translationX: -box.minX, y: -box.minY))
        }
    }

    let colorSpace = image.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)!
    let context = CIContext()
    do {
        try context.writePNGRepresentation(of: output, to: outURL, format: .RGBA8, colorSpace: colorSpace)
    } catch {
        fail("Could not save \(outURL.lastPathComponent): \(error.localizedDescription)")
    }
    print("{\"width\":\(Int(output.extent.width)),\"height\":\(Int(output.extent.height)),\"subjects\":\(result.allInstances.count)}")
}

if #available(macOS 14.0, *) {
    cutOut()
} else {
    fail("Removing backgrounds needs macOS 14 (Sonoma) or later.", 3)
}
