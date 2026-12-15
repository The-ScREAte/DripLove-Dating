import UIKit
import ImageIO
import UserNotifications

// Downloads the sender's photo (see `imageUrl` in the FCM data payload, resolved server-side in
// send-push-notification/index.ts) and attaches it to the push as a ROUND photo with the DripLove logo small at the
// lower right and, when `avatarActive` = "1" (that person is in the app right now), a green dot at the top left.
// Same look as CustomFirebaseMessagingService.java on Android. Only runs when the push sets aps.mutable-content = 1;
// a missing/failed image just falls back to the plain notification rather than blocking delivery.
class NotificationService: UNNotificationServiceExtension {

    var contentHandler: ((UNNotificationContent) -> Void)?
    var bestAttemptContent: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        self.contentHandler = contentHandler
        bestAttemptContent = (request.content.mutableCopy() as? UNMutableNotificationContent)

        guard let bestAttemptContent = bestAttemptContent,
              let imageUrlString = request.content.userInfo["imageUrl"] as? String,
              let imageUrl = URL(string: imageUrlString) else {
            contentHandler(request.content)
            return
        }
        let active = (request.content.userInfo["avatarActive"] as? String) == "1"

        downloadAvatar(from: imageUrl, active: active) { [weak self] attachment in
            if let attachment = attachment {
                bestAttemptContent.attachments = [attachment]
            }
            self?.contentHandler?(bestAttemptContent)
        }
    }

    // iOS gives this extension a few seconds; if the download hasn't
    // finished, deliver the notification as-is rather than let it get
    // dropped entirely.
    override func serviceExtensionTimeWillExpire() {
        if let contentHandler = contentHandler, let bestAttemptContent = bestAttemptContent {
            contentHandler(bestAttemptContent)
        }
    }

    private func downloadAvatar(from url: URL, active: Bool, completion: @escaping (UNNotificationAttachment?) -> Void) {
        let task = URLSession.shared.dataTask(with: url) { data, _, error in
            // Decode a DOWNSAMPLED copy (never the full-size image): this extension has a tight memory limit.
            guard let data = data, error == nil, data.count <= 6 * 1024 * 1024,
                  let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                      kCGImageSourceCreateThumbnailFromImageAlways: true,
                      kCGImageSourceCreateThumbnailWithTransform: true,
                      kCGImageSourceShouldCacheImmediately: true,
                      kCGImageSourceThumbnailMaxPixelSize: 512
                  ] as CFDictionary) else {
                completion(nil)
                return
            }
            let photo = UIImage(cgImage: thumb)
            let composed = NotificationService.compose(photo: photo, active: active)
            guard let png = composed.pngData() else {
                completion(nil)
                return
            }
            let tmpFile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
            do {
                try png.write(to: tmpFile)
                completion(try UNNotificationAttachment(identifier: "senderPhoto", url: tmpFile, options: nil))
            } catch {
                completion(nil)
            }
        }
        task.resume()
    }

    // Round photo, logo badge lower right (white ring), green dot top left when active.
    static func compose(photo: UIImage, active: Bool) -> UIImage {
        let size: CGFloat = 256
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format)
        return renderer.image { ctx in
            let cg = ctx.cgContext
            let full = CGRect(x: 0, y: 0, width: size, height: size)

            // centre-crop to a square, clip to a circle
            let side = min(photo.size.width, photo.size.height)
            let crop = CGRect(x: (photo.size.width - side) / 2, y: (photo.size.height - side) / 2, width: side, height: side)
            cg.saveGState()
            UIBezierPath(ovalIn: full).addClip()
            if let cropped = photo.cgImage?.cropping(to: CGRect(x: crop.origin.x * photo.scale, y: crop.origin.y * photo.scale,
                                                                 width: crop.width * photo.scale, height: crop.height * photo.scale)) {
                UIImage(cgImage: cropped, scale: 1, orientation: photo.imageOrientation).draw(in: full)
            } else {
                photo.draw(in: full)
            }
            cg.restoreGState()

            // logo, lower right
            let logoD = size * 0.34
            let ring = size * 0.025
            let logoRect = CGRect(x: size * 0.97 - logoD, y: size * 0.97 - logoD, width: logoD, height: logoD)
            UIColor.white.setFill()
            UIBezierPath(ovalIn: logoRect.insetBy(dx: -ring, dy: -ring)).fill()
            if let data = Data(base64Encoded: NotificationService.logoBase64), let logo = UIImage(data: data) {
                logo.draw(in: logoRect)
            }

            // green dot, top left, while that person is in the app right now
            if active {
                let dotD = size * 0.22
                let dotRect = CGRect(x: size * 0.03 + ring, y: size * 0.03 + ring, width: dotD, height: dotD)
                UIColor.white.setFill()
                UIBezierPath(ovalIn: dotRect.insetBy(dx: -ring, dy: -ring)).fill()
                UIColor(red: 0.133, green: 0.773, blue: 0.369, alpha: 1).setFill()
                UIBezierPath(ovalIn: dotRect).fill()
            }
        }
    }

    // The round DripLove logo (96 px) used for the small badge.
    static let logoBase64 = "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"
}
