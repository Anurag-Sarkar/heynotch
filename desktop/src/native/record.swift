// notch-record: records a meeting into one WAV file for transcription. It captures the computer's own audio (the
// other people on a Zoom / Meet / Teams call) with ScreenCaptureKit and the microphone (you) with AVAudioEngine, mixes
// them, and writes 16 kHz mono 16-bit PCM, which is what the server's speech-to-text likes. macOS 13 or later.
//
//   notch-record --out <meeting.wav> [--no-system] [--no-mic] [--no-prompt]
//   notch-record --check                         which permissions are already granted (asks for nothing)
//   notch-record --selftest [--out <test.wav>]   runs generated tones through the same mixer and writer, checks the file
//
// One JSON object per line on stdout:
//   {"event":"warning","message":"..","permission":"screen"|"microphone"|null}  one source can't record; the other goes on
//   {"event":"started","system":true,"mic":true}                               what is actually recording
//   {"event":"level","system":-34.2,"mic":-41.0,"seconds":12}                   about once a second; dBFS, null = not recording
//   {"event":"stopped","path":"..","seconds":63.4}                             the file is finished
//   {"event":"error","message":"..","permission":"screen"|"microphone"|null}    fatal; it exits non-zero
// It stops and finishes the file on SIGINT/SIGTERM/SIGHUP, a line "stop" on stdin, stdin closing (when it's a pipe), or
// the app that started it going away. The WAV header is fixed up after every write (10 times a second), so even a
// crash or kill -9 leaves a playable file, missing at most the last second.
// --no-prompt never triggers a permission prompt: a source that isn't already allowed is skipped with a warning.
// --test-tone records a generated 1 kHz tone instead of the microphone (for testing without permissions).
// Exit codes: 0 stopped normally, 1 no source could record, 2 the file couldn't be written, 64 bad arguments.
// Permissions belong to the app that starts it (Notch Desktop): Screen Recording for system audio, Microphone for the mic.
// Build: scripts/build-native.sh (swiftc -O -target <arch>-apple-macos13.0; the Command Line Tools are enough).
import AppKit
import AVFoundation
import CoreMedia
import ScreenCaptureKit

let rate = 16000.0     // output sample rate
let lag = 0.75         // the mixer writes this far behind real time, so chunks that arrive a little late still fit in
let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)!
let screenMessage = "System audio needs Screen Recording permission (System Settings > Privacy & Security > Screen & System Audio Recording)."
let micMessage = "The microphone needs Microphone permission (System Settings > Privacy & Security > Microphone)."

// MARK: - Output: one JSON object per line

enum JSONValue: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByNilLiteral {
    case str(String), num(Double), int(Int), bool(Bool), null
    init(stringLiteral value: String) { self = .str(value) }
    init(booleanLiteral value: Bool) { self = .bool(value) }
    init(integerLiteral value: Int) { self = .int(value) }
    init(nilLiteral: ()) { self = .null }
    static func opt(_ value: String?) -> JSONValue { value.map { .str($0) } ?? .null }
    static func opt(_ value: Double?) -> JSONValue { value.map { .num($0) } ?? .null }
    var text: String {
        switch self {
        case .str(let s): return quote(s)
        case .num(let d): return d.isFinite ? String(format: "%.1f", d) : "null"
        case .int(let i): return String(i)
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        }
    }
}

func quote(_ s: String) -> String {
    var out = "\""
    for u in s.unicodeScalars {
        switch u {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        default:
            if u.value < 0x20 { out += String(format: "\\u%04x", u.value) } else { out.unicodeScalars.append(u) }
        }
    }
    return out + "\""
}

let outputLock = NSLock()
func emit(_ fields: KeyValuePairs<String, JSONValue>) {
    let line = "{" + fields.map { "\(quote($0.key)):\($0.value.text)" }.joined(separator: ",") + "}\n"
    outputLock.lock()
    fputs(line, stdout)
    fflush(stdout)
    outputLock.unlock()
}

struct Failure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

// dBFS of a mean square, -100 for silence
func decibels(_ meanSquare: Double) -> Double { meanSquare > 1e-10 ? 10 * log10(meanSquare) : -100 }

// MARK: - WAV writer: 16 kHz mono 16-bit, written as it goes

final class WavWriter {
    let path: String
    private let fd: Int32
    private(set) var frames = 0
    private var closed = false

    init(path: String) throws {
        self.path = path
        fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
        guard fd >= 0 else { throw Failure("Could not create \(path): \(String(cString: strerror(errno)))") }
        updateHeader()
    }

    func append(_ samples: [Float]) throws {
        guard !closed, !samples.isEmpty else { return }
        let pcm = samples.map { s -> Int16 in Int16((max(-1, min(1, s.isFinite ? s : 0)) * 32767).rounded()) }  // little-endian on both archs
        try pcm.withUnsafeBytes { try write($0, at: 44 + frames * 2) }
        frames += samples.count
    }

    // Sizes in the header match what's on disk, so the file plays even if we never get to close it
    func updateHeader() {
        guard !closed else { return }
        let dataBytes = UInt32(frames * 2)
        var h: [UInt8] = []
        func text(_ s: String) { h += Array(s.utf8) }
        func u32(_ v: UInt32) { h += withUnsafeBytes(of: v.littleEndian) { Array($0) } }
        func u16(_ v: UInt16) { h += withUnsafeBytes(of: v.littleEndian) { Array($0) } }
        text("RIFF"); u32(36 + dataBytes); text("WAVE")
        text("fmt "); u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate) * 2); u16(2); u16(16)   // PCM, mono, 16-bit
        text("data"); u32(dataBytes)
        try? h.withUnsafeBytes { try write($0, at: 0) }
    }

    func close() {
        guard !closed else { return }
        updateHeader()
        fsync(fd)
        Darwin.close(fd)
        closed = true
    }

    private func write(_ bytes: UnsafeRawBufferPointer, at offset: Int) throws {
        var done = 0
        while done < bytes.count {
            let n = pwrite(fd, bytes.baseAddress! + done, bytes.count - done, off_t(offset + done))
            if n < 0 {
                if errno == EINTR { continue }
                throw Failure(String(cString: strerror(errno)))
            }
            done += n
        }
    }
}

// MARK: - Track: one source's audio, placed on the recording's timeline

// Positions count 16 kHz samples from the start of the recording. A source hands over chunks from its own thread;
// each is converted to 16 kHz mono and normally carries straight on from the previous one. The arrival time only
// places the first chunk, and any chunk after a gap or a drift of more than 0.3 s (ScreenCaptureKit sends nothing while
// nothing plays; a microphone gets swapped). Where a source had nothing, the mixer gets silence.
final class Track: @unchecked Sendable {
    private let lock = NSLock()
    private var pending: [Float] = []   // samples for positions base ..< base + pending.count
    private var base = 0                // first position not mixed yet
    private var next: Int?              // where the next chunk carries on
    private var converter: AVAudioConverter?
    var sumSquares = 0.0, measured = 0  // level meter; only the mixer touches these

    func add(_ buffer: AVAudioPCMBuffer, arrival: Double) {
        lock.lock(); defer { lock.unlock() }
        guard buffer.frameLength > 0, let samples = resample(buffer), !samples.isEmpty else { return }
        let byClock = Int((arrival * rate).rounded()) - samples.count
        var start = byClock
        if let next, abs(next - byClock) < Int(0.3 * rate) { start = next }
        next = start + samples.count
        var offset = start - base, from = 0
        if offset < 0 { from = -offset; offset = 0 }    // part of it is too late: already mixed
        guard from < samples.count else { return }
        let end = offset + samples.count - from
        if pending.count < end { pending.append(contentsOf: repeatElement(Float(0), count: end - pending.count)) }
        pending.replaceSubrange(offset..<end, with: samples[from...])
    }

    // The next `count` samples, silence where this source had nothing
    func take(_ count: Int) -> [Float] {
        lock.lock(); defer { lock.unlock() }
        let have = min(count, pending.count)
        var chunk = Array(pending[0..<have])
        pending.removeFirst(have)
        if have < count { chunk.append(contentsOf: repeatElement(Float(0), count: count - have)) }
        base += count
        return chunk
    }

    var buffered: Int { lock.lock(); defer { lock.unlock() }; return pending.count }

    // The source restarted (another microphone, a new stream): place its next chunk by arrival time again
    func restartTimeline() { lock.lock(); next = nil; lock.unlock() }

    private func resample(_ buffer: AVAudioPCMBuffer) -> [Float]? {
        if converter == nil || converter!.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: outFormat)
            converter?.downmix = true                                       // stereo / multichannel to mono
            converter?.sampleRateConverterQuality = AVAudioQuality.high.rawValue
        }
        guard let converter else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * rate / buffer.format.sampleRate) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: capacity) else { return nil }
        var given = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if given { inputStatus.pointee = .noDataNow; return nil }   // the converter keeps its state for the next chunk
            given = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, let data = out.floatChannelData else { return nil }
        return Array(UnsafeBufferPointer(start: data[0], count: Int(out.frameLength)))
    }
}

// MARK: - Mixer: adds the tracks up and writes them

final class Mixer {
    let writer: WavWriter
    let tracks: [Track]
    init(writer: WavWriter, tracks: [Track]) { self.writer = writer; self.tracks = tracks }

    // Writes everything up to position `target` (sample count from the start)
    func mix(upTo target: Int) throws {
        let count = target - writer.frames
        guard count > 0 else { return }
        var sum = [Float](repeating: 0, count: count)
        for track in tracks {
            let chunk = track.take(count)
            var squares = 0.0
            for i in 0..<count {
                sum[i] += chunk[i]
                squares += Double(chunk[i] * chunk[i])
            }
            track.sumSquares += squares
            track.measured += count
        }
        try writer.append(sum)
    }

    // dBFS of a track since the last call
    func level(_ track: Track) -> Double {
        defer { track.sumSquares = 0; track.measured = 0 }
        return decibels(track.measured > 0 ? track.sumSquares / Double(track.measured) : 0)
    }
}

struct Clock {
    let origin = DispatchTime.now().uptimeNanoseconds   // uptime: a Mac asleep doesn't add hours of silence
    func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds - origin) / 1e9 }
}

// MARK: - Microphone (AVAudioEngine)

final class Microphone {
    private let track: Track
    private let clock: Clock
    private var engine: AVAudioEngine?
    private var observer: NSObjectProtocol?
    private var stopped = false
    var onLost: ((String) -> Void)?      // on the main queue

    init(track: Track, clock: Clock) { self.track = track; self.clock = clock }

    func start() throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode                    // the default input device
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw Failure("The microphone has no input channels.") }
        let track = self.track, clock = self.clock
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in track.add(buffer, arrival: clock.now()) }
        engine.prepare()
        do { try engine.start() } catch { input.removeTap(onBus: 0); throw error }
        self.engine = engine
        // AirPods connected, another input picked, the device's format changed: the engine stops, so open it again
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            self?.restart(attempt: 0)
        }
    }

    private func restart(attempt: Int) {
        guard !stopped else { return }
        teardown()
        DispatchQueue.main.asyncAfter(deadline: .now() + (attempt == 0 ? 0.2 : 0.7)) { [weak self] in
            guard let self, !self.stopped, self.engine == nil else { return }
            self.track.restartTimeline()
            do { try self.start() } catch {
                if attempt < 3 { self.restart(attempt: attempt + 1) } else { self.onLost?("The microphone stopped: \(error.localizedDescription)") }
            }
        }
    }

    private func teardown() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
    }

    func stop() { stopped = true; teardown() }
}

// MARK: - System audio (ScreenCaptureKit)

final class SystemAudio: NSObject, SCStreamOutput, SCStreamDelegate {
    private let track: Track
    private let clock: Clock
    private var stream: SCStream?
    private let queue = DispatchQueue(label: "notch-record.system")
    private var stopping = false
    var onStop: ((Error) -> Void)?       // the stream ended by itself; on the main queue

    init(track: Track, clock: Clock) { self.track = track; self.clock = clock }

    // `done` runs on the main queue
    func start(_ done: @escaping (Error?) -> Void) {
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, error in
            DispatchQueue.main.async {
                guard !self.stopping else { return }
                let displays = content?.displays ?? []
                guard let display = displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? displays.first else {
                    done(error ?? Failure("No display to capture audio from.")); return
                }
                // Audio isn't tied to the display: this hears every app except this process
                let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
                let config = SCStreamConfiguration()
                config.capturesAudio = true
                config.excludesCurrentProcessAudio = true
                config.sampleRate = 48000
                config.channelCount = 2
                // A stream always carries video too; ask for as little as possible and ignore it
                config.width = 2
                config.height = 2
                config.minimumFrameInterval = CMTime(value: 3600, timescale: 1)
                config.showsCursor = false
                let stream = SCStream(filter: filter, configuration: config, delegate: self)
                do {
                    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.queue)
                    try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.queue)
                } catch { done(error); return }
                self.stream = stream
                stream.startCapture { error in DispatchQueue.main.async { done(error) } }
            }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, let buffer = pcmBuffer(sampleBuffer) else { return }    // video frames are dropped
        track.add(buffer, arrival: clock.now())
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async {
            guard !self.stopping, stream === self.stream else { return }
            self.stream = nil
            self.onStop?(error)
        }
    }

    func stop(_ done: @escaping () -> Void) {
        stopping = true
        guard let stream else { done(); return }
        stream.stopCapture { _ in done() }
    }

    private func pcmBuffer(_ sampleBuffer: CMSampleBuffer) -> AVAudioPCMBuffer? {
        guard CMSampleBufferIsValid(sampleBuffer), CMSampleBufferDataIsReady(sampleBuffer),
              let description = CMSampleBufferGetFormatDescription(sampleBuffer) else { return nil }
        let frames = CMSampleBufferGetNumSamples(sampleBuffer)
        let format = AVAudioFormat(cmAudioFormatDescription: description)
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else { return nil }
        buffer.frameLength = AVAudioFrameCount(frames)
        let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(sampleBuffer, at: 0, frameCount: Int32(frames), into: buffer.mutableAudioBufferList)
        return status == noErr ? buffer : nil
    }
}

// --test-tone: a generated 1 kHz tone stands in for the microphone (44.1 kHz 16-bit, a chunk every 0.1 s), so the
// whole recorder (stopping, the header, levels) can be tried without any permission
final class TestTone {
    private let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "notch-record.tone"))
    init(track: Track, clock: Clock) {
        var at = 0
        timer.schedule(deadline: .now() + 0.1, repeating: 0.1)
        timer.setEventHandler {
            track.add(micTone(at: at, frames: 4410), arrival: clock.now())
            at += 4410
        }
        timer.resume()
    }
    func stop() { timer.cancel() }
}

// A 1 kHz tone at 0.3 of full scale, the way a microphone might send it: 44.1 kHz mono 16-bit, starting at sample `at`
func micTone(at: Int, frames: Int) -> AVAudioPCMBuffer {
    let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 44100, channels: 1, interleaved: true)!
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames))!
    buffer.frameLength = AVAudioFrameCount(frames)
    let samples = buffer.int16ChannelData![0]
    for i in 0..<frames {
        let phase = 2 * Double.pi * 1000 * Double(at + i) / 44100
        samples[i] = Int16(0.3 * 32767 * sin(phase))
    }
    return buffer
}

// What to tell the app when ScreenCaptureKit fails
func systemProblem(_ error: Error) -> (message: String, permission: String?) {
    let ns = error as NSError
    if (ns.domain == SCStreamErrorDomain && ns.code == SCStreamError.Code.userDeclined.rawValue) || !CGPreflightScreenCaptureAccess() {
        return (screenMessage, "screen")
    }
    return ("System audio couldn't start: \(ns.localizedDescription)", nil)
}

// MARK: - Recorder: starts the sources, mixes, reports, stops

enum Source { case system, mic }
enum SourceState { case off, starting, running, failed }

final class Recorder {
    let path: String
    let wantSystem: Bool, wantMic: Bool, mayPrompt: Bool, testTone: Bool
    private let clock = Clock()
    private let systemTrack = Track(), micTrack = Track()
    private var system: SystemAudio?
    private var mic: Microphone?
    private var tone: TestTone?
    private var systemState = SourceState.off, micState = SourceState.off
    private var writer: WavWriter!
    private var mixer: Mixer!
    private let mixQueue = DispatchQueue(label: "notch-record.mix")
    private var timer: DispatchSourceTimer?
    private var announced = false, finishing = false, anyRan = false
    private var systemRestarts = 0

    init(path: String, system: Bool, mic: Bool, mayPrompt: Bool, testTone: Bool) {
        self.path = path; wantSystem = system; wantMic = mic; self.mayPrompt = mayPrompt; self.testTone = testTone
    }

    // Everything below runs on the main queue
    func start() {
        do { writer = try WavWriter(path: path) } catch { fail(error.localizedDescription, permission: nil, code: 2, removeFile: false) }
        mixer = Mixer(writer: writer, tracks: (wantSystem ? [systemTrack] : []) + (wantMic ? [micTrack] : []))
        startMixing()
        systemState = wantSystem ? .starting : .off
        micState = wantMic ? .starting : .off
        if wantSystem { startSystem() }
        if wantMic { startMic() }
    }

    private func startSystem() {
        if !mayPrompt && !CGPreflightScreenCaptureAccess() { sourceFailed(.system, screenMessage, "screen"); return }
        let audio = SystemAudio(track: systemTrack, clock: clock)
        system = audio
        audio.onStop = { [weak self] error in self?.systemStopped(error) }
        var answered = false
        audio.start { [weak self] error in
            guard let self, !answered else { if error == nil { audio.stop {} }; return }    // too late: already gave up
            answered = true
            if let error { let p = systemProblem(error); self.sourceFailed(.system, p.message, p.permission) } else { self.sourceRunning(.system) }
        }
        // ScreenCaptureKit may never answer (a permission prompt still open, say): don't wait for it forever
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self, !answered else { return }
            answered = true
            if CGPreflightScreenCaptureAccess() {
                self.sourceFailed(.system, "System audio didn't start within 5 seconds.", nil)
            } else {
                self.sourceFailed(.system, "System audio didn't start within 5 seconds. " + screenMessage, "screen")
            }
        }
    }

    // The stream ended by itself mid-recording
    private func systemStopped(_ error: Error) {
        guard !finishing, systemState == .running else { return }
        let ns = error as NSError
        let userEnded = ns.domain == SCStreamErrorDomain &&
            (ns.code == SCStreamError.Code.userDeclined.rawValue || ns.code == SCStreamError.Code.userStopped.rawValue)
        if !userEnded && systemRestarts < 3 {
            // e.g. a display was unplugged or the lid closed: start again on whatever display is there now
            systemRestarts += 1
            systemTrack.restartTimeline()
            system?.start { [weak self] error in
                if let error { let p = systemProblem(error); self?.sourceFailed(.system, "System audio stopped. " + p.message, p.permission) }
            }
            return
        }
        let p = systemProblem(error)
        sourceFailed(.system, userEnded && p.permission == nil ? "System audio was stopped from the menu bar." : "System audio stopped. " + p.message, p.permission)
    }

    private func startMic() {
        if testTone { tone = TestTone(track: micTrack, clock: clock); sourceRunning(.mic); return }
        guard AVCaptureDevice.default(for: .audio) != nil else { sourceFailed(.mic, "No microphone found.", nil); return }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            openMic()
        case .notDetermined:
            if !mayPrompt { sourceFailed(.mic, micMessage, "microphone"); return }
            // The prompt can be answered in place, so give the person time to click Allow
            var answered = false
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                DispatchQueue.main.async {
                    guard !answered else { return }
                    answered = true
                    if granted { self.openMic() } else { self.sourceFailed(.mic, micMessage, "microphone") }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
                guard !answered else { return }
                answered = true
                self.sourceFailed(.mic, "No answer to the microphone permission prompt. " + micMessage, "microphone")
            }
        default:    // denied, or restricted by a profile
            sourceFailed(.mic, micMessage, "microphone")
        }
    }

    private func openMic() {
        guard !finishing else { return }
        let microphone = Microphone(track: micTrack, clock: clock)
        microphone.onLost = { [weak self] message in self?.sourceFailed(.mic, message, nil) }
        do {
            try microphone.start()
            mic = microphone
            sourceRunning(.mic)
        } catch {
            sourceFailed(.mic, "Couldn't open the microphone: \(error.localizedDescription)", nil)
        }
    }

    private func sourceRunning(_ source: Source) {
        guard !finishing else { return }
        if source == .system { systemState = .running } else { micState = .running }
        anyRan = true
        settle()
    }

    // One source can't record. The other carries on if it can; if neither can, it's an error (or, mid-recording, the end)
    private func sourceFailed(_ source: Source, _ message: String, _ permission: String?) {
        guard !finishing else { return }
        let state = source == .system ? systemState : micState
        guard state == .starting || state == .running else { return }
        if source == .system { systemState = .failed } else { micState = .failed }
        let other = source == .system ? micState : systemState
        if other == .starting || other == .running {
            emit(["event": "warning", "message": .str(message), "permission": .opt(permission)])
            settle()
        } else if anyRan {
            emit(["event": "warning", "message": .str(message), "permission": .opt(permission)])
            finish()                                                     // keep what was recorded
        } else {
            fail(message, permission: permission, code: 1, removeFile: true)
        }
    }

    // Once every source has answered, say what's recording
    private func settle() {
        guard !announced, !finishing, systemState != .starting, micState != .starting else { return }
        guard systemState == .running || micState == .running else { return }
        announced = true
        emit(["event": "started", "system": .bool(systemState == .running), "mic": .bool(micState == .running)])
    }

    private func startMixing() {
        let timer = DispatchSource.makeTimerSource(queue: mixQueue)
        var lastLevel = 0.0
        timer.schedule(deadline: .now() + 0.1, repeating: 0.1)
        timer.setEventHandler { [unowned self] in
            let t = clock.now()
            do { try mixer.mix(upTo: Int((t - lag) * rate)) } catch {
                timer.cancel()
                DispatchQueue.main.async { self.fail("Couldn't write the recording: \(error.localizedDescription)", permission: nil, code: 2, removeFile: false) }
                return
            }
            writer.updateHeader()
            if t - lastLevel >= 1 {
                lastLevel = t
                let system = wantSystem ? mixer.level(systemTrack) : nil
                let mic = wantMic ? mixer.level(micTrack) : nil
                let seconds = writer.frames / Int(rate)
                DispatchQueue.main.async { self.reportLevels(system: system, mic: mic, seconds: seconds) }
            }
        }
        self.timer = timer
        timer.resume()
    }

    private func reportLevels(system: Double?, mic: Double?, seconds: Int) {
        guard announced, !finishing else { return }
        emit(["event": "level", "system": .opt(systemState == .running ? system : nil),
              "mic": .opt(micState == .running ? mic : nil), "seconds": .int(seconds)])
    }

    // Stop recording, finish the file, say where it is, quit
    func finish() {
        guard !finishing, writer != nil else { return }
        finishing = true
        mic?.stop()
        tone?.stop()
        mixQueue.sync {
            timer?.cancel()
            let end = max(Int(clock.now() * rate), writer.frames + max(systemTrack.buffered, micTrack.buffered))
            try? mixer.mix(upTo: end)
            writer.close()
        }
        guard anyRan else {
            unlink(path)
            emit(["event": "error", "message": "Stopped before any audio source started.", "permission": nil])
            exit(1)
        }
        emit(["event": "stopped", "path": .str(path), "seconds": .num(Double(writer.frames) / rate)])
        guard let system else { exit(0) }
        system.stop { exit(0) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exit(0) }
    }

    func fail(_ message: String, permission: String?, code: Int32, removeFile: Bool) -> Never {
        finishing = true
        mic?.stop()
        tone?.stop()
        if writer != nil { mixQueue.sync { timer?.cancel(); writer.close() } }
        if removeFile { unlink(path) }
        emit(["event": "error", "message": .str(message), "permission": .opt(permission)])
        exit(code)
    }
}

// MARK: - Self-test: generated tones through the same tracks, mixer and writer

// "System audio" arrives the way ScreenCaptureKit sends it: 48 kHz stereo float in 1024-frame chunks, sometimes up to
// 30 ms late, with a 440 Hz tone plus a 12 kHz one that resampling must filter out (sampled naively it would fold down
// to 4 kHz). It sends nothing from 1.5 to 2.0 s, like ScreenCaptureKit when nothing plays. "Microphone": 44.1 kHz mono
// 16-bit in 4410-frame chunks, a 1 kHz tone. Then the file is read back and measured.
func selfTest(path: String) -> Never {
    let writer: WavWriter
    do { writer = try WavWriter(path: path) } catch {
        emit(["event": "error", "message": .str(error.localizedDescription), "permission": nil]); exit(2)
    }
    let system = Track(), mic = Track()
    let mixer = Mixer(writer: writer, tracks: [system, mic])
    let systemFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 2, interleaved: false)!
    let length = 4.0
    var systemAt = 0, micAt = 0, chunks = 0, t = 0.0
    while t < length {
        t += 0.005
        while Double(systemAt + 1024) / 48000 + Double(chunks % 4) * 0.01 <= t, systemAt + 1024 <= Int(length * 48000) {
            let start = Double(systemAt) / 48000
            if start < 1.5 || start >= 2.0 {
                let b = AVAudioPCMBuffer(pcmFormat: systemFormat, frameCapacity: 1024)!
                b.frameLength = 1024
                for i in 0..<1024 {
                    let x = Double(systemAt + i) / 48000
                    let v = Float(0.3 * sin(2 * .pi * 440 * x) + 0.2 * sin(2 * .pi * 12000 * x))
                    b.floatChannelData![0][i] = v
                    b.floatChannelData![1][i] = v
                }
                system.add(b, arrival: t)
            }
            systemAt += 1024
            chunks += 1
        }
        while Double(micAt + 4410) / 44100 <= t, micAt + 4410 <= Int(length * 44100) {
            mic.add(micTone(at: micAt, frames: 4410), arrival: t)
            micAt += 4410
        }
        try? mixer.mix(upTo: Int((t - lag) * rate))
    }
    try? mixer.mix(upTo: Int(length * rate))
    writer.close()

    var problems: [String] = []
    guard let data = FileManager.default.contents(atPath: path), data.count >= 44 else {
        emit(["event": "error", "message": "Could not read the test file back.", "permission": nil]); exit(1)
    }
    let bytes = [UInt8](data)
    func u16(_ o: Int) -> Int { Int(bytes[o]) | Int(bytes[o + 1]) << 8 }
    func u32(_ o: Int) -> Int { u16(o) | u16(o + 2) << 16 }
    func tag(_ o: Int) -> String { String(decoding: bytes[o..<o + 4], as: UTF8.self) }
    if tag(0) != "RIFF" || tag(8) != "WAVE" || tag(12) != "fmt " || tag(36) != "data" { problems.append("bad chunk tags") }
    if u16(20) != 1 || u16(22) != 1 || u32(24) != 16000 || u16(34) != 16 { problems.append("not 16 kHz mono 16-bit PCM") }
    if u32(4) != bytes.count - 8 || u32(40) != bytes.count - 44 { problems.append("header sizes don't match the file") }
    let samples = stride(from: 44, to: bytes.count - 1, by: 2).map { Double(Int16(bitPattern: UInt16(u16($0)))) / 32768 }
    let seconds = Double(samples.count) / rate
    if abs(seconds - length) > 0.01 { problems.append("length \(seconds) s, expected \(length)") }
    // Amplitude of one frequency over a stretch of the file
    func amplitude(_ hz: Double, _ from: Double, _ to: Double) -> Double {
        let lo = Int(from * rate), hi = min(Int(to * rate), samples.count)
        guard hi > lo else { return 0 }
        var re = 0.0, im = 0.0
        for n in lo..<hi {
            let phase = 2 * .pi * hz * Double(n) / rate
            re += samples[n] * cos(phase)
            im -= samples[n] * sin(phase)
        }
        return 2 * (re * re + im * im).squareRoot() / Double(hi - lo)
    }
    let systemTone = amplitude(440, 0.5, 1.4), micTone = amplitude(1000, 0.5, 1.4), alias = amplitude(4000, 0.5, 1.4)
    let gapSystem = amplitude(440, 1.6, 1.9), gapMic = amplitude(1000, 1.6, 1.9)
    let afterSystem = amplitude(440, 2.5, 3.5), afterMic = amplitude(1000, 2.5, 3.5)
    func near(_ a: Double, _ expected: Double) -> Bool { abs(a - expected) < 0.03 }
    if !near(systemTone, 0.3) || !near(afterSystem, 0.3) { problems.append("system tone \(systemTone) / \(afterSystem), expected 0.3") }
    if !near(micTone, 0.3) || !near(gapMic, 0.3) || !near(afterMic, 0.3) { problems.append("mic tone \(micTone) / \(gapMic) / \(afterMic), expected 0.3") }
    if alias > 0.003 { problems.append("12 kHz folded down to 4 kHz at \(alias)") }
    if gapSystem > 0.003 { problems.append("system tone during its gap: \(gapSystem)") }
    emit(["event": "selftest", "ok": .bool(problems.isEmpty), "path": .str(path), "seconds": .num(seconds),
          "system": .num(decibels(systemTone * systemTone / 2)), "mic": .num(decibels(micTone * micTone / 2)),
          "alias": .num(decibels(alias * alias / 2)), "gap": .num(decibels(gapSystem * gapSystem / 2)),
          "problems": .str(problems.joined(separator: "; "))])
    exit(problems.isEmpty ? 0 : 1)
}

// MARK: - Main

setvbuf(stdout, nil, _IOLBF, 0)
signal(SIGPIPE, SIG_IGN)       // if the app stops reading, keep recording and finish the file instead of dying

func usage(_ problem: String) -> Never {
    emit(["event": "error", "message": .str(problem), "permission": nil])
    FileHandle.standardError.write("usage: notch-record --out <meeting.wav> [--no-system] [--no-mic] [--no-prompt] [--test-tone] | --check | --selftest [--out <test.wav>]\n".data(using: .utf8)!)
    exit(64)
}

var outPath: String?
var wantSystem = true, wantMic = true, mayPrompt = true, testTone = false, runSelfTest = false, runCheck = false
var argv = Array(CommandLine.arguments.dropFirst())
while !argv.isEmpty {
    let arg = argv.removeFirst()
    switch arg {
    case "--out": guard !argv.isEmpty else { usage("--out needs a path") }; outPath = argv.removeFirst()
    case "--no-system": wantSystem = false
    case "--no-mic": wantMic = false
    case "--no-prompt": mayPrompt = false
    case "--test-tone": testTone = true
    case "--selftest": runSelfTest = true
    case "--check": runCheck = true
    default:
        if arg.hasPrefix("--out=") { outPath = String(arg.dropFirst(6)) } else { usage("Unknown argument: \(arg)") }
    }
}
let fullPath = outPath.map { URL(fileURLWithPath: $0).standardizedFileURL.path }

if runCheck {
    let mic: String
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: mic = "granted"
    case .denied: mic = "denied"
    case .restricted: mic = "restricted"
    case .notDetermined: mic = "not-determined"
    @unknown default: mic = "unknown"
    }
    emit(["event": "permissions", "screen": CGPreflightScreenCaptureAccess() ? "granted" : "missing",
          "microphone": .str(mic), "hasMicrophone": .bool(AVCaptureDevice.default(for: .audio) != nil)])
    exit(0)
}
if runSelfTest { selfTest(path: fullPath ?? (NSTemporaryDirectory() as NSString).appendingPathComponent("notch-record-selftest.wav")) }
guard let fullPath else { usage("--out is required") }
guard wantSystem || wantMic else { usage("--no-system and --no-mic together leave nothing to record") }

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)            // no Dock icon, no window, never takes focus
let recorder = Recorder(path: fullPath, system: wantSystem, mic: wantMic, mayPrompt: mayPrompt, testTone: testTone)

var signalSources: [DispatchSourceSignal] = []
for sig in [SIGINT, SIGTERM, SIGHUP] {
    signal(sig, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    source.setEventHandler { recorder.finish() }
    source.resume()
    signalSources.append(source)
}

// "stop" on stdin stops it. stdin closing means the app that started us is gone, but only when it's a pipe (or a
// terminal's Ctrl-D): started with stdin on /dev/null, end of input means nothing.
var info = stat()
fstat(0, &info)
let stdinType = info.st_mode & S_IFMT
let stdinEndStops = stdinType == S_IFIFO || stdinType == S_IFSOCK || isatty(0) != 0
Thread.detachNewThread {
    while let line = readLine() {
        if line.trimmingCharacters(in: .whitespaces).lowercased() == "stop" { DispatchQueue.main.async { recorder.finish() } }
    }
    if stdinEndStops { DispatchQueue.main.async { recorder.finish() } }
}

let parent = getppid()
let parentWatch = DispatchSource.makeTimerSource(queue: .main)
parentWatch.schedule(deadline: .now() + 1, repeating: 1)
parentWatch.setEventHandler { if getppid() != parent { recorder.finish() } }   // Notch Desktop went away
parentWatch.resume()

DispatchQueue.main.async { recorder.start() }
app.run()
