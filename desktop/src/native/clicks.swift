// notch-clicks: prints "x y" (screen points, top-left origin like Electron's) for every mouse click anywhere on
// the screen, so the notch pill can close when you click outside it; and "d x y" / "u" while a button is held. It only watches clicks: macOS asks no
// permission for that (watching keys would need Accessibility). It quits when Notch Desktop does.
import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)            // no Dock icon, never takes focus

_ = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { _ in
    let p = NSEvent.mouseLocation                   // bottom-left origin of the main screen
    let top = NSScreen.screens.first?.frame.maxY ?? 0
    print("\(Int(p.x.rounded())) \(Int((top - p.y).rounded()))")
}

// While the left button is held down and moving (dragging a file, say), also print "d x y", then "u" when it's let
// go, so the pill can accept a file dropped on it even though it normally lets the mouse through.
var wasDown = false
var lastDrag = NSPoint(x: -1, y: -1)
Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
    let down = (NSEvent.pressedMouseButtons & 1) != 0
    if down {
        let p = NSEvent.mouseLocation
        if p != lastDrag {
            let top = NSScreen.screens.first?.frame.maxY ?? 0
            print("d \(Int(p.x.rounded())) \(Int((top - p.y).rounded()))")
            lastDrag = p
        }
        wasDown = true
    } else if wasDown {
        print("u")
        wasDown = false
        lastDrag = NSPoint(x: -1, y: -1)
    }
}

let parent = getppid()
Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
    if getppid() != parent { exit(0) }              // Notch Desktop went away
}
app.run()
