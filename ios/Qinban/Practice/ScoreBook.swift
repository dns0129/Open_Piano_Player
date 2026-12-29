import SwiftUI
import UIKit

/// A UIKit paging surface keeps inertial scrolling, pinch-to-zoom, and the
/// accessibility frame of every measure in the same coordinate space.
struct ScoreBook: UIViewRepresentable {
    let notation: PracticeNotation
    let grid: PracticeGrid
    let style: PracticeStyle
    let page: Int
    let beat: Double
    let bar: Int
    let reducedMotion: Bool
    let turn: (Int) -> Void
    let seek: (Double) -> Void

    func makeUIView(context: Context) -> PaperBook { PaperBook() }
    func updateUIView(_ view: PaperBook, context: Context) { view.update(self) }
}

final class PaperBook: UIScrollView, UIScrollViewDelegate {
    private var request: ScoreBook?
    private var drawnSize = CGSize.zero
    private var visible: [Int: ZoomPaper] = [:]

    init() {
        super.init(frame: .zero)
        delegate = self
        isPagingEnabled = true
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        isDirectionalLockEnabled = true
        scrollsToTop = false
        backgroundColor = .clear
        clipsToBounds = true
        accessibilityIdentifier = "practice.sheet"
    }

    required init?(coder: NSCoder) { return nil }

    func update(_ input: ScoreBook) {
        let previous = request
        request = input
        if previous?.grid != input.grid || previous?.style != input.style {
            replacePages()
        } else if previous?.page != input.page {
            let adjacent = abs((previous?.page ?? 0) - input.page) == 1
            present(animated: !input.reducedMotion && adjacent)
        } else {
            visible[input.page]?.paper.move(to: input.beat, bar: input.bar)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if drawnSize != bounds.size { replacePages() }
    }

    private func replacePages() {
        drawnSize = bounds.size
        for sheet in visible.values { sheet.removeFromSuperview() }
        visible.removeAll(keepingCapacity: true)
        guard let input = request, bounds.width > 20, bounds.height > 20 else { return }
        let count = input.grid.pages(input.notation.bars.count)
        contentSize = CGSize(width: bounds.width * CGFloat(count), height: bounds.height)
        present(animated: false)
    }

    private func present(animated: Bool) {
        guard let input = request, bounds.width > 20, bounds.height > 20 else { return }
        let page = input.page
        let count = input.grid.pages(input.notation.bars.count)
        let indices = max(0, page - 1)...min(count - 1, page + 1)
        for key in Array(visible.keys) where !indices.contains(key) {
            visible.removeValue(forKey: key)?.removeFromSuperview()
        }
        for i in [page, page - 1, page + 1] where indices.contains(i) {
            if visible[i] == nil {
                let frame = CGRect(x: CGFloat(i) * bounds.width, y: 0, width: bounds.width, height: bounds.height)
                let plan = EngravedPage(notation: input.notation, grid: input.grid, page: i,
                                        style: input.style, size: bounds.size)
                let sheet = ZoomPaper(frame: frame, plan: plan)
                sheet.paper.seek = { [weak self] value in self?.request?.seek(value) }
                sheet.zoomChanged = { [weak self] zoomed in
                    guard let self, self.request?.page == i else { return }
                    self.isScrollEnabled = !zoomed
                }
                visible[i] = sheet
                addSubview(sheet)
            }
            guard let sheet = visible[i] else { continue }
            sheet.accessibilityElementsHidden = i != page
            if i != page { sheet.setZoomScale(1, animated: false) }
            sheet.paper.move(to: input.beat, bar: input.bar)
        }
        isScrollEnabled = (visible[page]?.zoomScale ?? 1) <= 1.001
        let goal = CGPoint(x: CGFloat(page) * bounds.width, y: 0)
        if contentOffset != goal { setContentOffset(goal, animated: animated) }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { finishSwipe() }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { finishSwipe() }
    }

    private func finishSwipe() {
        guard let input = request, bounds.width > 20 else { return }
        let count = input.grid.pages(input.notation.bars.count)
        let index = min(count - 1, max(0, Int((contentOffset.x / bounds.width).rounded())))
        if index != input.page { input.turn(index) }
    }

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        guard let input = request else { return false }
        let next: Int
        switch direction {
        case .left, .next: next = input.page + 1
        case .right, .previous: next = input.page - 1
        default: return super.accessibilityScroll(direction)
        }
        guard (0..<input.grid.pages(input.notation.bars.count)).contains(next) else { return false }
        input.turn(next)
        UIAccessibility.post(notification: .pageScrolled, argument: "第 \(next + 1) 页")
        return true
    }
}

private final class ZoomPaper: UIScrollView, UIScrollViewDelegate {
    let paper: PrintedSheet
    var zoomChanged: ((Bool) -> Void)?

    init(frame: CGRect, plan: EngravedPage) {
        paper = PrintedSheet(size: frame.size, plan: plan)
        super.init(frame: frame)
        delegate = self
        minimumZoomScale = 1
        maximumZoomScale = 3
        bouncesZoom = true
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        scrollsToTop = false
        contentSize = frame.size
        panGestureRecognizer.isEnabled = false
        addSubview(paper)
        let open = UITapGestureRecognizer(target: self, action: #selector(magnify(_:)))
        open.numberOfTapsRequired = 2
        let position = UITapGestureRecognizer(target: self, action: #selector(position(_:)))
        position.require(toFail: open)
        addGestureRecognizer(open)
        addGestureRecognizer(position)
    }

    required init?(coder: NSCoder) { return nil }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { paper }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        let expanded = zoomScale > 1.001
        if expanded != panGestureRecognizer.isEnabled {
            panGestureRecognizer.isEnabled = expanded
            zoomChanged?(expanded)
        }
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        // Keep text sharp without allocating a multi-megapixel bitmap per
        // gesture step. Only the page being magnified needs a denser backing.
        paper.contentScaleFactor = min(3.5, max(1, scale) * (window?.screen.scale ?? 2))
    }

    @objc private func magnify(_ gesture: UITapGestureRecognizer) {
        let animated = !UIAccessibility.isReduceMotionEnabled
        if zoomScale > 1.001 { setZoomScale(1, animated: animated); return }
        let point = gesture.location(in: paper)
        let w = bounds.width / 2, h = bounds.height / 2
        zoom(to: CGRect(x: point.x - w / 2, y: point.y - h / 2, width: w, height: h), animated: animated)
    }

    @objc private func position(_ gesture: UITapGestureRecognizer) {
        let point = gesture.location(in: paper)
        guard let measure = paper.plan.bars.first(where: { $0.frame.contains(point) }) else { return }
        paper.seek?(measure.nearest(point))
    }
}
/// A single layer for all static ink. Only the tint layers change while playing.
private final class PrintedSheet: UIView {
    let plan: EngravedPage
    var seek: ((Double) -> Void)?
    private let shade = CALayer()
    private let indicator = CALayer()
    private let progress = CALayer()
    private static let ink = UIColor(red: 0.066, green: 0.157, blue: 0.133, alpha: 1).cgColor
    private static let rule = UIColor(red: 0.315, green: 0.405, blue: 0.366, alpha: 1).cgColor

    init(size: CGSize, plan: EngravedPage) {
        self.plan = plan
        super.init(frame: CGRect(origin: .zero, size: size))
        backgroundColor = .clear
        isOpaque = false
        isAccessibilityElement = false
        for accent in [shade, progress, indicator] {
            accent.cornerRadius = 2
            layer.addSublayer(accent)
        }
        shade.cornerRadius = 6
        shade.backgroundColor = UIColor(red: 0.065, green: 0.56, blue: 0.35, alpha: 0.078).cgColor
        progress.backgroundColor = UIColor(red: 0.05, green: 0.52, blue: 0.29, alpha: 0.17).cgColor
        indicator.backgroundColor = UIColor(red: 0.024, green: 0.49, blue: 0.27, alpha: 1).cgColor
        accessibilityElements = plan.bars.map { measure in
            let control = MeasureElement(accessibilityContainer: self)
            control.accessibilityIdentifier = "practice.bar.\(measure.index + 1)"
            control.accessibilityLabel = "第 \(measure.index + 1) 小节"
            control.accessibilityHint = "定位到小节开头"
            control.accessibilityTraits = .button
            control.accessibilityFrameInContainerSpace = measure.frame
            control.activate = { [weak self] in self?.seek?(measure.beat) }
            return control
        }
    }

    required init?(coder: NSCoder) { return nil }

    override func draw(_ rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext() else { return }
        plan.draw(in: context, ink: Self.ink, guide: Self.rule)
    }

    func move(to beat: Double, bar: Int) {
        let playing = plan.bars.first(where: { $0.index == bar })
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        shade.isHidden = playing == nil
        progress.isHidden = playing == nil
        indicator.isHidden = playing == nil
        guard let playing else { return }
        let rect = playing.frame
        let x = playing.cursor(beat)
        let w = min(18, max(6, rect.width / 12))
        shade.frame = rect
        progress.frame = CGRect(x: max(rect.minX, min(x - w / 2, rect.maxX - w)),
                                y: rect.minY + 3, width: w, height: rect.height - 6)
        indicator.frame = CGRect(x: x - w / 2, y: rect.maxY - 3, width: w, height: 3)
    }
}

private final class MeasureElement: UIAccessibilityElement {
    var activate: (() -> Void)?
    override func accessibilityActivate() -> Bool {
        guard let activate else { return false }
        activate()
        return true
    }
}
