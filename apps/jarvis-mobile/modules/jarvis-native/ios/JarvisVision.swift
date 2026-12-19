import Photos
import UIKit

/// Images for `look`: the system camera, or the newest screenshot or photo in
/// the library. Every image leaves here as a JPEG no larger than 1024 px on
/// its long side, base64-encoded.
enum JarvisVision {
  private static let longSide: CGFloat = 1024

  static func result(_ image: UIImage, takenAt: Date?) throws -> [String: Any] {
    let scaled = downscale(image)
    guard let jpeg = scaled.jpegData(compressionQuality: 0.7) else {
      throw JarvisNativeError.invalid("The image could not be encoded.")
    }
    var record: [String: Any] = [
      "base64": jpeg.base64EncodedString(),
      "width": Int(scaled.size.width),
      "height": Int(scaled.size.height),
    ]
    if let takenAt { record["takenAt"] = ISO8601DateFormatter().string(from: takenAt) }
    return record
  }

  private static func downscale(_ image: UIImage) -> UIImage {
    let size = image.size
    let factor = min(1, longSide / max(size.width, size.height))
    let target = CGSize(width: (size.width * factor).rounded(), height: (size.height * factor).rounded())
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    return UIGraphicsImageRenderer(size: target, format: format).image { _ in
      image.draw(in: CGRect(origin: .zero, size: target))
    }
  }

  // MARK: Library

  static func newest(screenshot: Bool) async throws -> [String: Any] {
    var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    if status == .notDetermined {
      status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
    }
    guard status == .authorized || status == .limited else {
      throw JarvisNativeError.denied("Photos access is off for Jarvis in Settings.")
    }
    let options = PHFetchOptions()
    options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    options.fetchLimit = 1
    let flag = PHAssetMediaSubtype.photoScreenshot.rawValue
    options.predicate = NSPredicate(
      format: screenshot ? "(mediaSubtype & %d) != 0" : "(mediaSubtype & %d) == 0", flag)
    guard let asset = PHAsset.fetchAssets(with: .image, options: options).firstObject else {
      throw JarvisNativeError.notFound(screenshot ? "No screenshots." : "No photos.")
    }
    let request = PHImageRequestOptions()
    request.deliveryMode = .highQualityFormat
    request.resizeMode = .exact
    request.isNetworkAccessAllowed = true
    let image: UIImage? = await withCheckedContinuation { continuation in
      PHImageManager.default().requestImage(
        for: asset, targetSize: CGSize(width: longSide, height: longSide),
        contentMode: .aspectFit, options: request
      ) { image, _ in
        continuation.resume(returning: image)
      }
    }
    guard let image else {
      throw JarvisNativeError.notFound("The image could not be loaded.")
    }
    return try result(image, takenAt: asset.creationDate)
  }

  // MARK: Camera

  @MainActor
  static func camera() async throws -> [String: Any] {
    guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
      throw JarvisNativeError.unavailable("This device has no camera.")
    }
    guard let presenter = topViewController() else {
      throw JarvisNativeError.unavailable("Nothing to present the camera from.")
    }
    let image: UIImage? = await withCheckedContinuation { continuation in
      let picker = UIImagePickerController()
      picker.sourceType = .camera
      let delegate = CameraDelegate(continuation: continuation)
      picker.delegate = delegate
      // The picker holds its delegate weakly; keep it alive until it answers.
      objc_setAssociatedObject(picker, &CameraDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
      presenter.present(picker, animated: true)
    }
    guard let image else {
      throw JarvisNativeError.notFound("He closed the camera without a photo.")
    }
    return try result(image, takenAt: Date())
  }

  @MainActor
  private static func topViewController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }
    var top = scene?.keyWindow?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }

  private final class CameraDelegate: NSObject, UIImagePickerControllerDelegate,
    UINavigationControllerDelegate
  {
    nonisolated(unsafe) static var key: UInt8 = 0
    private var continuation: CheckedContinuation<UIImage?, Never>?

    init(continuation: CheckedContinuation<UIImage?, Never>) {
      self.continuation = continuation
    }

    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      let image = info[.originalImage] as? UIImage
      picker.dismiss(animated: true)
      continuation?.resume(returning: image)
      continuation = nil
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
      picker.dismiss(animated: true)
      continuation?.resume(returning: nil)
      continuation = nil
    }
  }
}
