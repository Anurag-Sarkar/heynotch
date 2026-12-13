package main

// The read API (ports of search_contacts, list_chats, list_messages, get_last_interaction from
// whatsapp-mcp-server/whatsapp.py) and recipient resolution for /api/send.

import (
	"database/sql"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.mau.fi/whatsmeow/types"
)

// ---- JSON shapes ----------------------------------------------------------------------------------------------

type ContactOut struct {
	JID   string `json:"jid"`
	Name  string `json:"name"`
	Phone string `json:"phone"` // "" when only a LID is known
}

type ChatOut struct {
	JID          string  `json:"jid"`
	Name         string  `json:"name"`
	IsGroup      bool    `json:"is_group"`
	LastTime     *int64  `json:"last_time"`
	LastMessage  *string `json:"last_message"`
	LastSender   *string `json:"last_sender"`
	LastIsFromMe *bool   `json:"last_is_from_me"`
}

type MessageOut struct {
	ID         string  `json:"id"`
	ChatJID    string  `json:"chat_jid"`
	ChatName   string  `json:"chat_name"`
	SenderJID  string  `json:"sender_jid"`
	SenderName string  `json:"sender_name"`
	Text       string  `json:"text"`
	MediaType  *string `json:"media_type"`
	Time       int64   `json:"time"`
	FromMe     bool    `json:"from_me"`
}

// MessageEvent is the {"event":"message",...} line; fields in the documented order.
type MessageEvent struct {
	ID         string  `json:"id"`
	ChatJID    string  `json:"chat_jid"`
	ChatName   string  `json:"chat_name"`
	IsGroup    bool    `json:"is_group"`
	SenderJID  string  `json:"sender_jid"`
	SenderName string  `json:"sender_name"`
	Text       string  `json:"text"`
	MediaType  *string `json:"media_type"`
	Time       int64   `json:"time"`
	FromMe     bool    `json:"from_me"`
	Offline    bool    `json:"offline"`
}

func strPtrOrNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// hiddenChat: chats that aren't conversations (status updates, channels).
func hiddenChat(jid string) bool {
	return jid == "status@broadcast" || strings.HasSuffix(jid, "@newsletter") || strings.HasSuffix(jid, "@broadcast")
}

// ---- chats ----------------------------------------------------------------------------------------------------

// tsExpr turns a stored TIMESTAMP ("2026-12-11 12:31:30+05:30", as written by go-sqlite3) into unix seconds,
// so ordering and after/before filters are right even if the stored UTC offsets differ.
func tsExpr(col string) string { return "CAST(strftime('%s', " + col + ") AS INTEGER)" }

type chatRow struct {
	JID        string
	Stored     string
	ChatTS     sql.NullInt64
	HasLast    bool
	LastText   string
	LastSender string
	LastFromMe bool
	LastMedia  string
	LastTS     sql.NullInt64
}

// lastTime: the newest of the chat's last_message_time and its newest stored message.
func (c chatRow) lastTime() (int64, bool) {
	switch {
	case c.ChatTS.Valid && c.LastTS.Valid:
		return max(c.ChatTS.Int64, c.LastTS.Int64), true
	case c.ChatTS.Valid:
		return c.ChatTS.Int64, true
	case c.LastTS.Valid:
		return c.LastTS.Int64, true
	}
	return 0, false
}

// loadChats returns every chat (except status/channels) with its newest message, newest first.
func (a *App) loadChats() ([]chatRow, error) {
	rows, err := a.store.db.Query(`
		WITH last AS (
			SELECT chat_jid, content, sender, is_from_me, media_type, ` + tsExpr("timestamp") + ` AS ts,
				ROW_NUMBER() OVER (PARTITION BY chat_jid ORDER BY ` + tsExpr("timestamp") + ` DESC) AS rn
			FROM messages
		)
		SELECT c.jid, COALESCE(c.name, ''), ` + tsExpr("c.last_message_time") + `,
			l.chat_jid IS NOT NULL, COALESCE(l.content, ''), COALESCE(l.sender, ''), COALESCE(l.is_from_me, 0),
			COALESCE(l.media_type, ''), l.ts
		FROM chats c LEFT JOIN last l ON l.chat_jid = c.jid AND l.rn = 1
		ORDER BY c.last_message_time DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []chatRow
	for rows.Next() {
		var c chatRow
		if err := rows.Scan(&c.JID, &c.Stored, &c.ChatTS, &c.HasLast, &c.LastText, &c.LastSender, &c.LastFromMe,
			&c.LastMedia, &c.LastTS); err != nil {
			return nil, err
		}
		if hiddenChat(c.JID) {
			continue
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.SliceStable(out, func(i, j int) bool {
		ti, _ := out[i].lastTime()
		tj, _ := out[j].lastTime()
		return ti > tj
	})
	return out, nil
}

// chatNames: jid -> stored chat name, for naming message senders.
func (a *App) chatNames() map[string]string {
	m := map[string]string{}
	rows, err := a.store.db.Query("SELECT jid, COALESCE(name, '') FROM chats")
	if err != nil {
		return m
	}
	defer rows.Close()
	for rows.Next() {
		var j, n string
		if rows.Scan(&j, &n) == nil {
			m[j] = n
		}
	}
	return m
}

// storedNameFor: the stored chat name for any of the given JIDs, preferring a real name over a number.
func storedNameFor(names map[string]string, jids []string) string {
	fallback := ""
	for _, j := range jids {
		if n := names[j]; n != "" {
			if !isNumberish(n) {
				return n
			}
			if fallback == "" {
				fallback = n
			}
		}
	}
	return fallback
}

// listChats ports list_chats: newest first; with a query, only chats whose (resolved) name matches, best first.
func (a *App) listChats(query string, limit int) ([]ChatOut, error) {
	book := a.book.Get()
	chats, err := a.loadChats()
	if err != nil {
		return nil, err
	}
	if query != "" {
		type scored struct {
			s float64
			c chatRow
		}
		var hits []scored
		for _, c := range chats {
			if s := matches(query, book.nameOf(c.JID, c.Stored), c.JID); s > 0 {
				hits = append(hits, scored{s, c})
			}
		}
		sort.SliceStable(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
		chats = chats[:0]
		for _, h := range hits {
			chats = append(chats, h.c)
		}
	}
	if len(chats) > limit {
		chats = chats[:limit]
	}
	names := a.chatNames()
	own := a.ownJID()
	out := make([]ChatOut, 0, len(chats))
	for _, c := range chats {
		co := ChatOut{JID: c.JID, Name: book.displayName(c.JID, c.Stored), IsGroup: isGroupJID(c.JID)}
		if t, ok := c.lastTime(); ok {
			co.LastTime = &t
		}
		if c.HasLast {
			text := c.LastText
			if text == "" && c.LastMedia != "" {
				text = "[" + c.LastMedia + "]"
			}
			_, sender := senderOf(book, names, c.LastSender, c.JID, c.LastFromMe, own, "")
			fromMe := c.LastFromMe
			co.LastMessage, co.LastSender, co.LastIsFromMe = &text, &sender, &fromMe
		}
		out = append(out, co)
	}
	return out, nil
}

// ---- senders --------------------------------------------------------------------------------------------------

// senderJIDOf turns the stored sender (a bare user like "9198..." for live messages, or a full JID for group
// history) into a JID.
func senderJIDOf(book *bookData, names map[string]string, stored, chatJID string) string {
	switch {
	case stored == "":
		return chatJID
	case strings.Contains(stored, "@"):
		if j, err := types.ParseJID(stored); err == nil {
			return j.ToNonAD().String()
		}
		return stored
	case !isGroupJID(chatJID) && userOf(chatJID) == stored:
		return chatJID
	}
	if _, ok := book.lid2pn[stored]; ok || book.lidUsers[stored] {
		return stored + "@lid"
	}
	if _, ok := names[stored+"@lid"]; ok {
		return stored + "@lid"
	}
	return stored + "@s.whatsapp.net"
}

// senderOf returns the sender's JID and display name ("Me" for your own messages). pushName is the name the
// sender gave themselves, used when the address book has nothing better.
func senderOf(book *bookData, names map[string]string, stored, chatJID string, fromMe bool, own, pushName string) (string, string) {
	if fromMe {
		if own != "" {
			return own, "Me"
		}
		return senderJIDOf(book, names, stored, chatJID), "Me"
	}
	j := senderJIDOf(book, names, stored, chatJID)
	name := book.nameOf(j, storedNameFor(names, book.altJIDs(j)))
	if (name == "" || isNumberish(name)) && pushName != "" {
		name = pushName
	}
	if name == "" {
		name = book.phoneOf(j)
	}
	return j, name
}

// ---- contacts -------------------------------------------------------------------------------------------------

type contactHit struct {
	key   string // phone number, or LID digits when no phone is known
	jid   string
	name  string
	phone string
	score float64
}

// contactHits ports search_contacts: non-group chats whose name/JID contains the query, plus address-book
// entries that match loosely; one entry per person, best first.
func (a *App) contactHits(book *bookData, query string) ([]contactHit, error) {
	pattern := "%" + query + "%"
	rows, err := a.store.db.Query(`
		SELECT DISTINCT jid, COALESCE(name, '') FROM chats
		WHERE (LOWER(name) LIKE LOWER(?) OR LOWER(jid) LIKE LOWER(?)) AND jid NOT LIKE '%@g.us'
		ORDER BY name, jid LIMIT 50`, pattern, pattern)
	if err != nil {
		return nil, err
	}
	found := map[string]*contactHit{}
	var order []string
	put := func(h *contactHit) {
		if _, ok := found[h.key]; !ok {
			order = append(order, h.key)
		}
		found[h.key] = h
	}
	for rows.Next() {
		var jid, name string
		if err := rows.Scan(&jid, &name); err != nil {
			rows.Close()
			return nil, err
		}
		if hiddenChat(jid) {
			continue
		}
		put(book.contactFor(jid, book.nameOf(jid, name), 1))
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, user := range book.order {
		name := book.names[user]
		jid := user + "@s.whatsapp.net"
		if book.lidUsers[user] {
			jid = user + "@lid"
		}
		h := book.contactFor(jid, name, 0)
		h.score = matches(query, name, h.key)
		if h.score > 0 && (found[h.key] == nil || found[h.key].score < h.score) {
			put(h)
		}
	}
	out := make([]contactHit, 0, len(order))
	for _, k := range order {
		out = append(out, *found[k])
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].score > out[j].score })
	return out, nil
}

func (d *bookData) contactFor(jid, name string, score float64) *contactHit {
	key := d.personKey(jid)
	h := &contactHit{key: key, jid: d.sendableJID(jid), name: name, score: score}
	if !strings.HasSuffix(h.jid, "@lid") {
		h.phone = userOf(h.jid)
	}
	if h.name == "" {
		h.name = key
	}
	return h
}

func (a *App) searchContacts(query string, limit int) ([]ContactOut, error) {
	hits, err := a.contactHits(a.book.Get(), query)
	if err != nil {
		return nil, err
	}
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]ContactOut, 0, len(hits))
	for _, h := range hits {
		out = append(out, ContactOut{JID: h.jid, Name: h.name, Phone: h.phone})
	}
	return out, nil
}

// ---- resolving names ------------------------------------------------------------------------------------------

// phoneDigits returns the digits if s looks like a phone number ("+91 98765-43210"), else "".
func phoneDigits(s string) string {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(s, "+")
	var sb strings.Builder
	for _, r := range s {
		switch {
		case r >= '0' && r <= '9':
			sb.WriteRune(r)
		case r == ' ' || r == '-' || r == '(' || r == ')' || r == '.':
		default:
			return ""
		}
	}
	if sb.Len() < 6 {
		return ""
	}
	return sb.String()
}

type candidate struct {
	key     string
	jid     string
	name    string
	phone   string
	score   float64
	exact   bool
	group   bool
	recency int64
}

// ErrAmbiguous carries the "Which one: A, B?" question.
type ErrAmbiguous struct{ Question string }

func (e *ErrAmbiguous) Error() string { return e.Question }

// resolveName finds the one contact or group a name refers to: an exact name wins, else the single best fuzzy
// match; several equally good matches give *ErrAmbiguous. Groups are included only when allowGroups.
func (a *App) resolveName(name string, allowGroups bool) (*candidate, error) {
	book := a.book.Get()
	byKey := map[string]*candidate{}
	var order []string
	add := func(c candidate) {
		c.exact = isExactName(name, c.name)
		old, ok := byKey[c.key]
		if !ok {
			order = append(order, c.key)
			byKey[c.key] = &c
			return
		}
		if c.score > old.score || (c.exact && !old.exact) {
			c.recency = max(c.recency, old.recency)
			c.exact = c.exact || old.exact
			byKey[c.key] = &c
		} else {
			old.recency = max(c.recency, old.recency)
			old.exact = old.exact || c.exact
		}
	}
	hits, err := a.contactHits(book, name)
	if err != nil {
		return nil, err
	}
	for _, h := range hits {
		add(candidate{key: h.key, jid: h.jid, name: h.name, phone: h.phone, score: h.score})
	}
	chats, err := a.loadChats()
	if err != nil {
		return nil, err
	}
	for _, c := range chats {
		group := isGroupJID(c.JID)
		if group && !allowGroups {
			continue
		}
		n := book.nameOf(c.JID, c.Stored)
		s := matches(name, n, c.JID)
		if s <= 0 {
			continue
		}
		t, _ := c.lastTime()
		h := book.contactFor(c.JID, n, s)
		add(candidate{key: h.key, jid: h.jid, name: book.displayName(c.JID, c.Stored), phone: h.phone, score: s, group: group, recency: t})
	}
	var all []*candidate
	for _, k := range order {
		all = append(all, byKey[k])
	}
	if len(all) == 0 {
		return nil, fmt.Errorf("No contact or chat matches %q", name)
	}
	var pool []*candidate
	for _, c := range all {
		if c.exact {
			pool = append(pool, c)
		}
	}
	if len(pool) == 0 {
		top := 0.0
		for _, c := range all {
			top = max(top, c.score)
		}
		for _, c := range all {
			if c.score == top {
				pool = append(pool, c)
			}
		}
	}
	if len(pool) == 1 {
		return pool[0], nil
	}
	sort.SliceStable(pool, func(i, j int) bool { return pool[i].recency > pool[j].recency })
	return nil, &ErrAmbiguous{Question: whichOne(pool)}
}

func whichOne(pool []*candidate) string {
	count := map[string]int{}
	for _, c := range pool {
		count[c.name]++
	}
	var labels []string
	for i, c := range pool {
		if i == 8 {
			labels = append(labels, fmt.Sprintf("or %d more", len(pool)-i))
			break
		}
		label := c.name
		if count[c.name] > 1 {
			switch {
			case c.group:
				label += " (group)"
			case c.phone != "":
				label += " (+" + c.phone + ")"
			default:
				label += " (" + c.jid + ")"
			}
		}
		labels = append(labels, label)
	}
	return "Which one: " + strings.Join(labels, ", ") + "?"
}

// resolveTarget turns a JID, phone number or name into a JID. label is a readable name for messages.
func (a *App) resolveTarget(s string, allowGroups bool) (jid, label string, err error) {
	s = strings.TrimSpace(s)
	if strings.Contains(s, "@") {
		return s, s, nil
	}
	if d := phoneDigits(s); d != "" {
		return d + "@s.whatsapp.net", s, nil
	}
	c, err := a.resolveName(s, allowGroups)
	if err != nil {
		return "", "", err
	}
	return c.jid, c.name, nil
}

// resolveChat turns the chat parameter (JID, phone or name) into the chat JIDs to read (a person's phone and LID
// chats both count). Names are matched against chats only; the best match wins (exact name, then score, then
// the most recent chat).
func (a *App) resolveChat(s string) ([]string, error) {
	book := a.book.Get()
	s = strings.TrimSpace(s)
	if strings.Contains(s, "@") {
		return book.altJIDs(s), nil
	}
	if d := phoneDigits(s); d != "" {
		return book.altJIDs(d + "@s.whatsapp.net"), nil
	}
	chats, err := a.loadChats()
	if err != nil {
		return nil, err
	}
	var best *chatRow
	bestScore, bestExact := 0.0, false
	for i := range chats { // chats are newest first, so ties keep the most recent
		c := &chats[i]
		n := book.nameOf(c.JID, c.Stored)
		sc := matches(s, n, c.JID)
		if sc <= 0 {
			continue
		}
		ex := isExactName(s, n)
		if best == nil || (ex && !bestExact) || (ex == bestExact && sc > bestScore) {
			best, bestScore, bestExact = c, sc, ex
		}
	}
	if best == nil {
		return nil, fmt.Errorf("No chat matches %q", s)
	}
	return book.altJIDs(best.JID), nil
}

// ---- messages -------------------------------------------------------------------------------------------------

type messageFilter struct {
	chatJIDs []string // messages in these chats ...
	senders  []string // ... or (OR) sent by these (stored sender values)
	text     string
	after    int64
	before   int64
	limit    int
}

func placeholders(n int) string { return strings.TrimSuffix(strings.Repeat("?,", n), ",") }

// queryMessages ports list_messages / get_last_interaction: newest first.
func (a *App) queryMessages(f messageFilter) ([]MessageOut, error) {
	q := `SELECT m.id, m.chat_jid, COALESCE(c.name, ''), COALESCE(m.sender, ''), COALESCE(m.content, ''),
		COALESCE(m.media_type, ''), COALESCE(` + tsExpr("m.timestamp") + `, 0) AS ts, COALESCE(m.is_from_me, 0)
		FROM messages m JOIN chats c ON m.chat_jid = c.jid`
	var where []string
	var args []any
	var who []string
	if len(f.chatJIDs) > 0 {
		who = append(who, "m.chat_jid IN ("+placeholders(len(f.chatJIDs))+")")
		for _, j := range f.chatJIDs {
			args = append(args, j)
		}
	}
	if len(f.senders) > 0 {
		who = append(who, "m.sender IN ("+placeholders(len(f.senders))+")")
		for _, s := range f.senders {
			args = append(args, s)
		}
	}
	if len(who) > 0 {
		where = append(where, "("+strings.Join(who, " OR ")+")")
	}
	if f.text != "" {
		where = append(where, "LOWER(m.content) LIKE LOWER(?)")
		args = append(args, "%"+f.text+"%")
	}
	if f.after != 0 {
		where = append(where, tsExpr("m.timestamp")+" > ?")
		args = append(args, f.after)
	}
	if f.before != 0 {
		where = append(where, tsExpr("m.timestamp")+" < ?")
		args = append(args, f.before)
	}
	if len(where) > 0 {
		q += " WHERE " + strings.Join(where, " AND ")
	}
	q += " ORDER BY ts DESC LIMIT ?"
	args = append(args, f.limit)

	rows, err := a.store.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	book := a.book.Get()
	names := a.chatNames()
	own := a.ownJID()
	out := []MessageOut{}
	for rows.Next() {
		var m MessageOut
		var stored, sender, media string
		if err := rows.Scan(&m.ID, &m.ChatJID, &stored, &sender, &m.Text, &media, &m.Time, &m.FromMe); err != nil {
			return nil, err
		}
		m.ChatName = book.displayName(m.ChatJID, stored)
		m.SenderJID, m.SenderName = senderOf(book, names, sender, m.ChatJID, m.FromMe, own, "")
		m.MediaType = strPtrOrNil(media)
		out = append(out, m)
	}
	return out, rows.Err()
}

// lastWith ports get_last_interaction: the newest message in the person's chat or sent by them anywhere.
func (a *App) lastWith(jid string) (*MessageOut, error) {
	book := a.book.Get()
	f := messageFilter{chatJIDs: book.altJIDs(jid), limit: 1}
	if !isGroupJID(jid) {
		for _, j := range f.chatJIDs {
			f.senders = append(f.senders, j, userOf(j))
		}
	}
	msgs, err := a.queryMessages(f)
	if err != nil || len(msgs) == 0 {
		return nil, err
	}
	return &msgs[0], nil
}

// ---- HTTP handlers --------------------------------------------------------------------------------------------

func intParam(r *http.Request, name string, def, lo, hi int) int {
	v, err := strconv.Atoi(r.URL.Query().Get(name))
	if err != nil {
		return def
	}
	return min(max(v, lo), hi)
}

// timeParam accepts unix seconds (or milliseconds), or an ISO-8601 date/time (local time if no offset).
func timeParam(r *http.Request, name string) (int64, error) {
	s := strings.TrimSpace(r.URL.Query().Get(name))
	if s == "" {
		return 0, nil
	}
	if n, err := strconv.ParseFloat(s, 64); err == nil {
		if n > 1e11 {
			n /= 1000
		}
		return int64(n), nil
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.Unix(), nil
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02T15:04", "2006-01-02"} {
		if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
			return t.Unix(), nil
		}
	}
	return 0, fmt.Errorf("%s: use unix seconds or an ISO-8601 date/time", name)
}

func getOnly(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Method not allowed"})
		return false
	}
	return true
}

func (a *App) handleContacts(w http.ResponseWriter, r *http.Request) {
	if !getOnly(w, r) {
		return
	}
	out, err := a.searchContacts(strings.TrimSpace(r.URL.Query().Get("query")), intParam(r, "limit", 20, 1, 200))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) handleChats(w http.ResponseWriter, r *http.Request) {
	if !getOnly(w, r) {
		return
	}
	out, err := a.listChats(strings.TrimSpace(r.URL.Query().Get("query")), intParam(r, "limit", 20, 1, 1000))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) handleMessages(w http.ResponseWriter, r *http.Request) {
	if !getOnly(w, r) {
		return
	}
	f := messageFilter{text: strings.TrimSpace(r.URL.Query().Get("query")), limit: intParam(r, "limit", 20, 1, 1000)}
	var err error
	if f.after, err = timeParam(r, "after"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if f.before, err = timeParam(r, "before"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if chat := strings.TrimSpace(r.URL.Query().Get("chat")); chat != "" {
		if f.chatJIDs, err = a.resolveChat(chat); err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
	}
	out, err := a.queryMessages(f)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) handleLast(w http.ResponseWriter, r *http.Request) {
	if !getOnly(w, r) {
		return
	}
	who := strings.TrimSpace(r.URL.Query().Get("jid"))
	if who == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "jid is required (a JID, phone number or name)"})
		return
	}
	jid, _, err := a.resolveTarget(who, true)
	if err != nil {
		code := http.StatusNotFound
		if _, ok := err.(*ErrAmbiguous); ok {
			code = http.StatusConflict
		}
		writeJSON(w, code, map[string]string{"error": err.Error()})
		return
	}
	m, err := a.lastWith(jid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, m) // null when there is no message
}
