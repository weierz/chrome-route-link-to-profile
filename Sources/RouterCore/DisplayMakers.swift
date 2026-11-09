import Foundation
import IOKit

/// The maker of a connected display. Chrome reports only the model name, such as
/// "Q24V4W1G5", so the native app reads the maker from macOS to label the display.
public struct DisplayInfo: Codable, Equatable, Sendable {
    public var name: String
    public var maker: String

    public init(name: String, maker: String) {
        self.name = name
        self.maker = maker
    }
}

public enum DisplayMakers {
    /// Brands for the three-letter maker codes in a display's EDID. Unknown codes are left
    /// out rather than shown, since a bare code reads like noise.
    static let brands: [String: String] = [
        "ACI": "ASUS", "ACR": "Acer", "AOC": "AOC", "APP": "Apple", "AUS": "ASUS", "BNQ": "BenQ",
        "DEL": "Dell", "DLL": "Dell", "EIZ": "EIZO", "ENC": "EIZO", "FUS": "Fujitsu", "GBT": "Gigabyte",
        "GSM": "LG", "HKC": "HKC", "HPN": "HP", "HWP": "HP", "HSD": "Hannspree", "IVM": "iiyama",
        "KTC": "KTC", "LEN": "Lenovo", "MSI": "MSI", "NEC": "NEC", "PHL": "Philips", "SAM": "Samsung",
        "SHP": "Sharp", "SNY": "Sony", "TOS": "Toshiba", "VSC": "ViewSonic", "XMI": "Xiaomi",
        "HUA": "Huawei", "INN": "Innocn", "KOS": "KOORUI", "MEI": "Panasonic", "ZOW": "BenQ ZOWIE",
    ]

    public static func brand(forCode code: String) -> String? {
        brands[code.trimmingCharacters(in: .whitespaces).uppercased()]
    }

    /// External displays macOS knows a maker for. Apple silicon keeps each display's EDID
    /// details on its framebuffer service.
    public static func connected() -> [DisplayInfo] {
        var iterator: io_iterator_t = 0
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOMobileFramebuffer"), &iterator) == KERN_SUCCESS else {
            return []
        }
        defer { IOObjectRelease(iterator) }
        var found: [DisplayInfo] = []
        while case let service = IOIteratorNext(iterator), service != 0 {
            defer { IOObjectRelease(service) }
            guard let attributes = IORegistryEntryCreateCFProperty(service, "DisplayAttributes" as CFString, kCFAllocatorDefault, 0)?
                    .takeRetainedValue() as? [String: Any],
                  let product = attributes["ProductAttributes"] as? [String: Any],
                  let name = product["ProductName"] as? String, !name.isEmpty,
                  let code = product["ManufacturerID"] as? String,
                  let maker = brand(forCode: code) else { continue }
            let info = DisplayInfo(name: name, maker: maker)
            if !found.contains(info) { found.append(info) }
        }
        return found
    }
}
