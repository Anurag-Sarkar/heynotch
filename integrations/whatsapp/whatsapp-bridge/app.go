package main

// Process lifecycle for running the bridge under the Notch Desktop app (or by hand / on the Notch server):
// flags, the JSON event lines on stdout, the HTTP API on 127.0.0.1, linking (QR), and clean shutdown.
//
// stdout carries only JSON event lines ({"event":...}); every log line goes to stderr.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/mdp/qrterminal"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
)

type Config struct {
	DataDir string
	Port    int
	Offline bool
}

func parseConfig() Config {
	var c Config
	flag.StringVar(&c.DataDir, "data", "store", "folder holding messages.db and whatsapp.db (created if missing)")
	flag.IntVar(&c.Port, "port", 8080, "HTTP port on 127.0.0.1 (0 picks a free one; the ready event says which)")
	flag.BoolVar(&c.Offline, "offline", false, "open the databases read-only and serve the read API; never connect to WhatsApp")
	flag.Parse()
	return c
}

// ---- stdout events and stderr logs ----------------------------------------------------------------------------

var stdoutMu sync.Mutex

// emit writes one {"event":"<event>",...payload fields} line to stdout. payload is a struct or map (or nil).
func emit(event string, payload any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	name, _ := json.Marshal(event)
	line := append([]byte(`{"event":`), name...)
	if payload != nil && enc.Encode(payload) == nil {
		if body := bytes.TrimSpace(buf.Bytes()); len(body) > 2 && body[0] == '{' {
			line = append(append(line, ','), body[1:]...)
		} else {
			line = append(line, '}')
		}
	} else {
		line = append(line, '}')
	}
	line = append(line, '\n')
	stdoutMu.Lock()
	os.Stdout.Write(line)
	stdoutMu.Unlock()
}

func emitError(msg string, fatal bool) {
	emit("error", map[string]any{"message": msg, "fatal": fatal})
}

type stderrLogger struct {
	mod string
	min int
}

func newLogger(module string) waLog.Logger { return &stderrLogger{mod: module, min: 1} }

func (l *stderrLogger) outputf(level string, n int, msg string, args ...any) {
	if n < l.min {
		return
	}
	fmt.Fprintf(os.Stderr, "%s [%s %s] %s\n", time.Now().Format("15:04:05.000"), l.mod, level, fmt.Sprintf(msg, args...))
}
func (l *stderrLogger) Debugf(msg string, args ...any) { l.outputf("DEBUG", 0, msg, args...) }
func (l *stderrLogger) Infof(msg string, args ...any)  { l.outputf("INFO", 1, msg, args...) }
func (l *stderrLogger) Warnf(msg string, args ...any)  { l.outputf("WARN", 2, msg, args...) }
func (l *stderrLogger) Errorf(msg string, args ...any) { l.outputf("ERROR", 3, msg, args...) }
func (l *stderrLogger) Sub(module string) waLog.Logger {
	return &stderrLogger{mod: l.mod + "/" + module, min: l.min}
}

func isTerminal(f *os.File) bool {
	fi, err := f.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
}

// stdinIsPipe: stdin is a pipe/socket (spawned by the desktop), not a terminal, /dev/null or a file.
func stdinIsPipe() bool {
	fi, err := os.Stdin.Stat()
	return err == nil && fi.Mode()&(os.ModeNamedPipe|os.ModeSocket) != 0
}

// sqliteDSN builds a go-sqlite3 DSN for a plain file path (works with Windows paths); a file: URI is used only
// when the path itself contains '?', which go-sqlite3 would otherwise read as the start of the parameters.
func sqliteDSN(path, params string) string {
	if !strings.ContainsRune(path, '?') {
		return path + "?" + params
	}
	p := filepath.ToSlash(path)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return "file://" + strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23").Replace(p) + "?" + params
}

// ---- the app --------------------------------------------------------------------------------------------------

type App struct {
	cfg       Config
	log       waLog.Logger
	store     *MessageStore
	book      *AddressBook
	container *sqlstore.Container // nil in --offline mode

	mu       sync.Mutex
	client   *whatsmeow.Client // nil in --offline mode; replaced after a logout
	qr       string            // current pairing code while waiting for a scan
	pairing  bool
	stopping bool

	catchUpUntil atomic.Int64 // unix ms; set by OfflineSyncPreview, cleared by OfflineSyncCompleted (expires on its own)
	ctx          context.Context
	stop         chan string
}

func main() {
	cfg := parseConfig()
	log := newLogger("Bridge")
	a, err := newApp(cfg, log)
	if err != nil {
		log.Errorf("%v", err)
		emitError(err.Error(), true)
		os.Exit(1)
	}
	os.Exit(a.run())
}

func newApp(cfg Config, log waLog.Logger) (*App, error) {
	if abs, err := filepath.Abs(cfg.DataDir); err == nil {
		cfg.DataDir = abs
	}
	a := &App{cfg: cfg, log: log, ctx: context.Background(), stop: make(chan string, 4)}
	waPath := filepath.Join(cfg.DataDir, "whatsapp.db")
	var err error
	if cfg.Offline {
		if a.store, err = OpenMessageStore(cfg.DataDir, true); err != nil {
			return nil, err
		}
	} else {
		if a.store, err = OpenMessageStore(cfg.DataDir, false); err != nil {
			return nil, err
		}
		a.container, err = sqlstore.New(a.ctx, "sqlite3", sqliteDSN(waPath, "_foreign_keys=on"), newLogger("Database"))
		if err != nil {
			a.store.Close()
			return nil, fmt.Errorf("failed to open %s: %v", waPath, err)
		}
	}
	a.book = NewAddressBook(waPath, log.Warnf)
	return a, nil
}

func (a *App) closeAll() {
	a.book.Close()
	a.store.Close()
	if a.container != nil {
		a.container.Close()
	}
}

func (a *App) requestStop(reason string) {
	select {
	case a.stop <- reason:
	default:
	}
}

func (a *App) run() int {
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(a.cfg.Port)))
	if err != nil {
		a.closeAll()
		msg := fmt.Sprintf("cannot listen on 127.0.0.1:%d: %v", a.cfg.Port, err)
		a.log.Errorf("%s", msg)
		emitError(msg, true)
		return 1
	}
	srv := &http.Server{Handler: a.guard(a.routes()), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			a.log.Errorf("HTTP server: %v", err)
			emitError("HTTP server: "+err.Error(), true)
			a.requestStop("HTTP server failed")
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port
	mode := ""
	if a.cfg.Offline {
		mode = ", offline: read-only, not connecting to WhatsApp"
	}
	a.log.Infof("API on http://127.0.0.1:%d (data: %s%s)", port, a.cfg.DataDir, mode)
	emit("ready", map[string]any{"port": port})

	sig := make(chan os.Signal, 2)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	go func() { a.requestStop("signal: " + (<-sig).String()) }()
	if stdinIsPipe() { // the desktop holds our stdin; when it goes away (or closes it), stop
		go func() {
			io.Copy(io.Discard, os.Stdin)
			a.requestStop("stdin closed")
		}()
	}
	if !a.cfg.Offline {
		go a.startWhatsApp()
	}

	reason := <-a.stop
	a.log.Infof("Stopping (%s)", reason)
	go func() {
		time.Sleep(10 * time.Second)
		a.log.Errorf("Shutdown took too long; exiting")
		os.Exit(1)
	}()
	a.mu.Lock()
	a.stopping = true
	cli := a.client
	a.mu.Unlock()
	if cli != nil {
		cli.Disconnect()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	srv.Shutdown(ctx)
	cancel()
	a.closeAll()
	return 0
}

// ---- WhatsApp connection --------------------------------------------------------------------------------------

func (a *App) currentClient() *whatsmeow.Client {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.client
}

func (a *App) newClient(device *store.Device) *whatsmeow.Client {
	cli := whatsmeow.NewClient(device, newLogger("Client"))
	cli.InitialAutoReconnect = true
	cli.AddEventHandler(func(evt any) { a.onEvent(cli, evt) })
	return cli
}

func (a *App) startWhatsApp() {
	device, err := a.container.GetFirstDevice(a.ctx)
	if err != nil {
		a.log.Errorf("Failed to load the device: %v", err)
		emitError("failed to load the device from whatsapp.db: "+err.Error(), true)
		a.requestStop("device store failed")
		return
	}
	cli := a.newClient(device)
	a.mu.Lock()
	if a.stopping {
		a.mu.Unlock()
		return
	}
	a.client = cli
	a.mu.Unlock()
	if cli.Store.ID == nil {
		a.log.Infof("Not linked yet; waiting for a QR scan")
		if err := a.startPairing(); err != nil {
			a.log.Errorf("Pairing: %v", err)
			emitError("pairing: "+err.Error(), false)
		}
		return
	}
	if err := cli.Connect(); err != nil {
		a.log.Errorf("Failed to connect: %v", err)
		emitError("connect: "+err.Error(), false)
	}
}

var errAlreadyLinked = errors.New("already linked")

// startPairing connects without keys so WhatsApp issues QR codes ("qr" events). It ends with a scan
// ("connected"), or after about two minutes without one ("qr_timeout"; POST /api/link starts again).
func (a *App) startPairing() error {
	a.mu.Lock()
	cli := a.client
	switch {
	case cli == nil || a.stopping:
		a.mu.Unlock()
		return errors.New("not ready")
	case cli.Store.ID != nil:
		a.mu.Unlock()
		return errAlreadyLinked
	case a.pairing:
		a.mu.Unlock()
		return nil
	}
	a.pairing = true
	a.mu.Unlock()
	if cli.IsConnected() {
		cli.Disconnect()
	}
	ch, err := cli.GetQRChannel(a.ctx)
	if err == nil {
		err = cli.Connect()
	}
	if err != nil {
		a.mu.Lock()
		a.pairing = false
		a.mu.Unlock()
		return err
	}
	go a.watchQR(cli, ch)
	return nil
}

func (a *App) setQR(cli *whatsmeow.Client, code string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.client != cli {
		return false
	}
	a.qr = code
	return true
}

func (a *App) watchQR(cli *whatsmeow.Client, ch <-chan whatsmeow.QRChannelItem) {
	drawQR := isTerminal(os.Stdout) // a person is watching: also draw it in the terminal (on stderr)
	for item := range ch {
		switch item.Event {
		case whatsmeow.QRChannelEventCode:
			if !a.setQR(cli, item.Code) {
				continue
			}
			emit("qr", map[string]any{"code": item.Code})
			if drawQR {
				fmt.Fprintln(os.Stderr, "\nScan this QR code in WhatsApp > Settings > Linked devices:")
				qrterminal.GenerateHalfBlock(item.Code, qrterminal.L, os.Stderr)
			}
		case whatsmeow.QRChannelSuccess.Event:
			a.setQR(cli, "")
			a.log.Infof("QR scanned; linking...")
		case whatsmeow.QRChannelTimeout.Event:
			if a.setQR(cli, "") {
				a.log.Infof("No scan in time; POST /api/link to get a new QR code")
				emit("qr_timeout", nil)
			}
		case whatsmeow.QRChannelEventPasskeyRequest, whatsmeow.QRChannelEventPasskeyResponse:
			a.log.Infof("Pairing step: %s", item.Event)
		default:
			a.setQR(cli, "")
			msg := item.Event
			if item.Error != nil {
				msg += ": " + item.Error.Error()
			}
			a.log.Errorf("Pairing failed: %s", msg)
			emitError("pairing failed: "+msg, false)
		}
	}
	a.mu.Lock()
	if a.client == cli {
		a.pairing = false
	}
	a.mu.Unlock()
}

// resetClient replaces a logged-out client (whatsmeow deletes its keys) with a fresh unlinked device. It doesn't
// start pairing; POST /api/link does. (A new device, not GetFirstDevice: after a remote logout the old keys may not
// be deleted from whatsapp.db yet.)
func (a *App) resetClient() {
	cli := a.newClient(a.container.NewDevice())
	a.mu.Lock()
	if a.stopping {
		a.mu.Unlock()
		return
	}
	old := a.client
	a.client, a.qr, a.pairing = cli, "", false
	a.mu.Unlock()
	if old != nil {
		old.Disconnect()
		old.RemoveEventHandlers()
	}
}

func (a *App) onEvent(cli *whatsmeow.Client, evt any) {
	if cli != a.currentClient() {
		return
	}
	switch v := evt.(type) {
	case *events.Message:
		a.handleMessage(cli, v)
	case *events.HistorySync:
		handleHistorySync(cli, a.store, v, a.log) // straight to the DB; no events for the bulk sync
	case *events.Connected:
		a.catchUpUntil.Store(0)
		jid := ""
		if cli.Store.ID != nil {
			jid = cli.Store.ID.ToNonAD().String()
		}
		a.log.Infof("Connected to WhatsApp as %s", jid)
		emit("connected", map[string]any{"jid": jid, "name": cli.Store.PushName})
	case *events.OfflineSyncPreview:
		a.log.Infof("Catching up on %d messages received while offline", v.Messages)
		if v.Messages > 0 {
			a.catchUpUntil.Store(time.Now().Add(3 * time.Minute).UnixMilli())
		}
	case *events.OfflineSyncCompleted:
		a.catchUpUntil.Store(0)
	case *events.Disconnected:
		a.catchUpUntil.Store(0)
		if cli.Store.ID != nil { // (while pairing, a disconnect just means the QR codes ran out)
			a.log.Warnf("Disconnected; reconnecting automatically")
			emit("disconnected", nil)
		}
	case *events.StreamReplaced:
		a.log.Errorf("Another client connected with these keys; this one was disconnected")
		emit("disconnected", map[string]any{"reason": "replaced"})
	case *events.LoggedOut:
		a.log.Warnf("Logged out by WhatsApp (%s); link again with POST /api/link", v.Reason)
		emit("logged_out", map[string]any{"reason": v.Reason.String()})
		go a.resetClient()
	case *events.TemporaryBan:
		emitError("temporarily banned by WhatsApp: "+v.String(), false)
	case *events.ClientOutdated:
		emitError("WhatsApp rejected this client version; update whatsmeow and rebuild the bridge", false)
	case *events.ConnectFailure:
		if !v.Reason.IsLoggedOut() {
			emitError(fmt.Sprintf("connect failure: %s %s", v.Reason, v.Message), false)
		}
	}
}

func (a *App) ownJID() string {
	if a.cfg.Offline {
		if j, _, ok := a.book.Device(); ok {
			if p, err := types.ParseJID(j); err == nil {
				return p.ToNonAD().String()
			}
		}
		return ""
	}
	if cli := a.currentClient(); cli != nil && cli.Store.ID != nil {
		return cli.Store.ID.ToNonAD().String()
	}
	return ""
}

// handleMessage stores a live message (as before) and emits it as a "message" event.
func (a *App) handleMessage(cli *whatsmeow.Client, msg *events.Message) {
	chatJID := msg.Info.Chat.String()
	sender := msg.Info.Sender.User

	// Get appropriate chat name (pass nil for conversation since we don't have one for regular messages)
	name := GetChatName(cli, a.store, msg.Info.Chat, chatJID, nil, sender, a.log)

	// Update chat in database with the message timestamp (keeps last message time updated)
	if err := a.store.StoreChat(chatJID, name, msg.Info.Timestamp); err != nil {
		a.log.Warnf("Failed to store chat: %v", err)
	}

	content := extractTextContent(msg.Message)
	mediaType, filename, url, mediaKey, fileSHA256, fileEncSHA256, fileLength := extractMediaInfo(msg.Message)
	if content == "" && mediaType == "" {
		return
	}
	err := a.store.StoreMessage(msg.Info.ID, chatJID, sender, content, msg.Info.Timestamp, msg.Info.IsFromMe,
		mediaType, filename, url, mediaKey, fileSHA256, fileEncSHA256, fileLength)
	if err != nil {
		a.log.Warnf("Failed to store message: %v", err)
	} else {
		direction := "←"
		if msg.Info.IsFromMe {
			direction = "→"
		}
		kind := "text"
		if mediaType != "" {
			kind = mediaType
		}
		a.log.Infof("%s %s in %s (%s)", direction, sender, chatJID, kind)
	}
	if hiddenChat(chatJID) { // status updates and channels aren't conversations
		return
	}

	book := a.book.Get()
	senderJID := msg.Info.Sender.ToNonAD().String()
	senderName := "Me"
	if msg.Info.IsFromMe {
		if own := a.ownJID(); own != "" {
			senderJID = own
		}
	} else {
		alts := book.altJIDs(senderJID)
		senderName = book.nameOf(senderJID, storedNameFor(a.store.ChatNames(alts), alts))
		if (senderName == "" || isNumberish(senderName)) && msg.Info.PushName != "" {
			senderName = msg.Info.PushName
		}
		if senderName == "" {
			senderName = book.phoneOf(senderJID)
		}
	}
	ts := msg.Info.Timestamp
	emit("message", MessageEvent{
		ID: msg.Info.ID, ChatJID: chatJID, ChatName: book.displayName(chatJID, name), IsGroup: msg.Info.Chat.Server == types.GroupServer,
		SenderJID: senderJID, SenderName: senderName, Text: content, MediaType: strPtrOrNil(mediaType),
		Time: ts.Unix(), FromMe: msg.Info.IsFromMe,
		Offline: time.Now().UnixMilli() < a.catchUpUntil.Load() || time.Since(ts) > 5*time.Minute,
	})
}

// recordSent stores a message sent through /api/send (WhatsApp doesn't echo it back to this device) and emits it.
func (a *App) recordSent(cli *whatsmeow.Client, to types.JID, s *sentMessage) {
	book := a.book.Get()
	chatJID := a.store.ExistingChat(book.altJIDs(to.String()))
	if chatJID == "" {
		chatJID = to.String()
	}
	chat, err := types.ParseJID(chatJID)
	if err != nil {
		chat = to
	}
	name := GetChatName(cli, a.store, chat, chatJID, nil, "", a.log)
	ts := s.resp.Timestamp
	if ts.IsZero() {
		ts = time.Now()
	}
	own := ""
	if cli.Store.ID != nil {
		own = cli.Store.ID.User
	}
	if err := a.store.StoreChat(chatJID, name, ts); err != nil {
		a.log.Warnf("Failed to store chat: %v", err)
	}
	if err := a.store.StoreMessage(s.resp.ID, chatJID, own, s.text, ts, true, s.mediaType, s.filename, s.url,
		s.mediaKey, s.fileSHA256, s.fileEncSHA256, s.fileLength); err != nil {
		a.log.Warnf("Failed to store sent message: %v", err)
	}
	emit("message", MessageEvent{
		ID: s.resp.ID, ChatJID: chatJID, ChatName: book.displayName(chatJID, name), IsGroup: chat.Server == types.GroupServer,
		SenderJID: a.ownJID(), SenderName: "Me", Text: s.text, MediaType: strPtrOrNil(s.mediaType),
		Time: ts.Unix(), FromMe: true,
	})
}

// ---- HTTP -----------------------------------------------------------------------------------------------------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
}

func isLoopbackHost(h string) bool { return h == "127.0.0.1" || h == "localhost" || h == "::1" }

// guard keeps web pages away from the API: the Host must be loopback (no DNS rebinding) and requests from a
// browser page on another origin are refused (no cross-site POST /api/send). Call it from Node / the Electron
// main process, curl, Python, etc. (no Origin header).
func (a *App) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if !isLoopbackHost(strings.Trim(host, "[]")) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden host"})
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			sameOrigin := err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host == r.Host
			if !sameOrigin && !(err == nil && u.Scheme == "file") {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-origin requests are not allowed"})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *App) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/send", a.handleSend)
	mux.HandleFunc("/api/download", a.handleDownload)
	mux.HandleFunc("/api/status", a.handleStatus)
	mux.HandleFunc("/api/contacts", a.handleContacts)
	mux.HandleFunc("/api/chats", a.handleChats)
	mux.HandleFunc("/api/messages", a.handleMessages)
	mux.HandleFunc("/api/last", a.handleLast)
	mux.HandleFunc("/api/logout", a.handleLogout)
	mux.HandleFunc("/api/link", a.handleLink)
	return mux
}

type statusOut struct {
	Connected   bool    `json:"connected"` // linked and online
	LoggedIn    bool    `json:"logged_in"` // this device is linked (keys present)
	JID         *string `json:"jid"`
	Name        *string `json:"name"`
	QR          *string `json:"qr"` // current pairing code while waiting for a scan
	Pairing     bool    `json:"pairing"`
	OfflineMode bool    `json:"offline_mode"`
}

func (a *App) handleStatus(w http.ResponseWriter, r *http.Request) {
	if !getOnly(w, r) {
		return
	}
	st := statusOut{OfflineMode: a.cfg.Offline}
	if a.cfg.Offline {
		if j, name, ok := a.book.Device(); ok {
			st.LoggedIn = true
			if p, err := types.ParseJID(j); err == nil {
				j = p.ToNonAD().String()
			}
			st.JID, st.Name = strPtrOrNil(j), strPtrOrNil(name)
		}
		writeJSON(w, http.StatusOK, st)
		return
	}
	a.mu.Lock()
	cli, qr, pairing := a.client, a.qr, a.pairing
	a.mu.Unlock()
	if cli != nil {
		st.Connected = cli.IsLoggedIn()
		if cli.Store.ID != nil {
			st.LoggedIn = true
			st.JID = strPtrOrNil(cli.Store.ID.ToNonAD().String())
			st.Name = strPtrOrNil(cli.Store.PushName)
		}
	}
	st.QR, st.Pairing = strPtrOrNil(qr), pairing
	writeJSON(w, http.StatusOK, st)
}

// handleSend: POST {recipient, message, media_path?}. recipient is a phone number, a JID (person or group) or a
// name, resolved like search_contacts. An ambiguous or unknown name sends nothing and answers
// {success:false, message:"Which one: A, B?"} (HTTP 200).
func (a *App) handleSend(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req SendMessageRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request format", http.StatusBadRequest)
		return
	}
	if req.Recipient == "" {
		http.Error(w, "Recipient is required", http.StatusBadRequest)
		return
	}
	if req.Message == "" && req.MediaPath == "" {
		http.Error(w, "Message or media path is required", http.StatusBadRequest)
		return
	}
	a.log.Infof("Request to send a message (media: %v)", req.MediaPath != "")

	target, label, err := a.resolveTarget(req.Recipient, true)
	if err != nil {
		writeJSON(w, http.StatusOK, SendMessageResponse{Success: false, Message: err.Error()})
		return
	}
	recipientJID, err := types.ParseJID(target)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, SendMessageResponse{Success: false, Message: fmt.Sprintf("Error parsing JID: %v", err)})
		return
	}
	if a.cfg.Offline {
		writeJSON(w, http.StatusServiceUnavailable, SendMessageResponse{Success: false,
			Message: fmt.Sprintf("Offline mode: not sending (recipient resolved to %s, %s)", label, recipientJID)})
		return
	}
	cli := a.currentClient()
	sent, err := sendWhatsAppMessage(cli, recipientJID, req.Message, req.MediaPath)
	if err != nil {
		a.log.Warnf("Send failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, SendMessageResponse{Success: false, Message: err.Error()})
		return
	}
	a.recordSent(cli, recipientJID, sent)
	message := fmt.Sprintf("Message sent to %s", req.Recipient)
	if label != strings.TrimSpace(req.Recipient) {
		message = fmt.Sprintf("Message sent to %s (%s)", label, recipientJID)
	}
	writeJSON(w, http.StatusOK, SendMessageResponse{Success: true, Message: message})
}

func (a *App) handleDownload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req DownloadMediaRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request format", http.StatusBadRequest)
		return
	}
	if req.MessageID == "" || req.ChatJID == "" {
		http.Error(w, "Message ID and Chat JID are required", http.StatusBadRequest)
		return
	}
	cli := a.currentClient()
	if a.cfg.Offline || cli == nil {
		writeJSON(w, http.StatusServiceUnavailable, DownloadMediaResponse{Success: false, Message: "Failed to download media: not connected (offline mode)"})
		return
	}
	success, mediaType, filename, path, err := downloadMedia(cli, a.store, a.cfg.DataDir, req.MessageID, req.ChatJID)
	if !success || err != nil {
		errMsg := "Unknown error"
		if err != nil {
			errMsg = err.Error()
		}
		writeJSON(w, http.StatusInternalServerError, DownloadMediaResponse{Success: false, Message: fmt.Sprintf("Failed to download media: %s", errMsg)})
		return
	}
	writeJSON(w, http.StatusOK, DownloadMediaResponse{Success: true, Message: fmt.Sprintf("Successfully downloaded %s media", mediaType),
		Filename: filename, Path: path})
}

// handleLogout: POST, unlinks this device (it disappears from the phone's Linked devices).
func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, SendMessageResponse{Success: false, Message: "Method not allowed"})
		return
	}
	cli := a.currentClient()
	if a.cfg.Offline || cli == nil {
		writeJSON(w, http.StatusServiceUnavailable, SendMessageResponse{Success: false, Message: "Offline mode: can't unlink"})
		return
	}
	if cli.Store.ID == nil {
		writeJSON(w, http.StatusBadRequest, SendMessageResponse{Success: false, Message: "Not linked"})
		return
	}
	ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
	defer cancel()
	if err := cli.Logout(ctx); err != nil {
		writeJSON(w, http.StatusInternalServerError, SendMessageResponse{Success: false, Message: "Unlink failed: " + err.Error()})
		return
	}
	a.log.Infof("Unlinked this device")
	emit("logged_out", map[string]any{"reason": "unlinked"})
	a.resetClient()
	writeJSON(w, http.StatusOK, SendMessageResponse{Success: true, Message: "Unlinked"})
}

// handleLink: POST, starts pairing (new "qr" events) when not linked, e.g. after "logged_out" or "qr_timeout".
func (a *App) handleLink(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, SendMessageResponse{Success: false, Message: "Method not allowed"})
		return
	}
	if a.cfg.Offline {
		writeJSON(w, http.StatusServiceUnavailable, SendMessageResponse{Success: false, Message: "Offline mode: can't link"})
		return
	}
	switch err := a.startPairing(); {
	case errors.Is(err, errAlreadyLinked):
		writeJSON(w, http.StatusBadRequest, SendMessageResponse{Success: false, Message: "Already linked"})
	case err != nil:
		writeJSON(w, http.StatusInternalServerError, SendMessageResponse{Success: false, Message: "Pairing failed: " + err.Error()})
	default:
		writeJSON(w, http.StatusOK, SendMessageResponse{Success: true, Message: "Waiting for a QR scan (watch for qr events)"})
	}
}
