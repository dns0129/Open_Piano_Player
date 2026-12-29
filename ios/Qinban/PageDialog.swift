import Foundation

@MainActor
final class PageDialog: Identifiable {
    let id = UUID()
    let message: String
    let allowsInput: Bool
    private var reply: ((String?) -> Void)?

    init(_ message: String, allowsInput: Bool = false, reply: @escaping (String?) -> Void) {
        self.message = String(message.prefix(1000))
        self.allowsInput = allowsInput
        self.reply = reply
    }

    // A system dismissal and a button action can both finish the same alert.
    func answer(_ value: String?) {
        let callback = reply
        reply = nil
        callback?(value)
    }
}
