package main

// Name resolution, ported from whatsapp-mcp-server/whatsapp.py (_book, _phone_of, _name_of, _norm, _matches).
//
// WhatsApp hides many chats behind "LID" ids (e.g. 73263568965729@lid), so the chats table often holds a number
// instead of a name. The phone's address book (whatsapp.db: whatsmeow_contacts + whatsmeow_lid_map) gives the
// real names, and names are matched loosely ("Bhagwati" finds "Bhagavati").

import (
	"database/sql"
	"os"
	"strings"
	"sync"
	"time"
	"unicode"
)

// AddressBook reads the address book from whatsapp.db, reloading when the file changes.
type AddressBook struct {
	path string
	log  func(format string, args ...any)

	mu       sync.Mutex
	db       *sql.DB // query-only connection, opened on first use
	mtime    time.Time
	loadedAt time.Time
	data     *bookData
}

type bookData struct {
	names    map[string]string // user part of their_jid -> full_name > first_name > business_name > push_name
	order    []string          // keys of names in first-seen order (the iteration order of the Python dict)
	lidUsers map[string]bool   // users that appear as <user>@lid in whatsmeow_contacts
	lid2pn   map[string]string
	pn2lid   map[string]string
}

var emptyBook = &bookData{names: map[string]string{}, lidUsers: map[string]bool{}, lid2pn: map[string]string{}, pn2lid: map[string]string{}}

// While connected, whatsapp.db changes every few seconds (keys, sessions); don't reload more often than this.
const bookMinReload = 5 * time.Second

func NewAddressBook(path string, log func(format string, args ...any)) *AddressBook {
	return &AddressBook{path: path, log: log, data: emptyBook}
}

func (b *AddressBook) Close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.db != nil {
		b.db.Close()
		b.db = nil
	}
}

// conn returns the query-only connection to whatsapp.db, or nil if the file doesn't exist (it is never created here).
func (b *AddressBook) conn() *sql.DB {
	if b.db != nil {
		return b.db
	}
	if _, err := os.Stat(b.path); err != nil {
		return nil
	}
	db, err := sql.Open("sqlite3", sqliteDSN(b.path, "_query_only=1"))
	if err != nil {
		b.log("address book: %v", err)
		return nil
	}
	b.db = db
	return db
}

// Get returns the current address book (cached; reloaded when whatsapp.db changes).
func (b *AddressBook) Get() *bookData {
	b.mu.Lock()
	defer b.mu.Unlock()
	st, err := os.Stat(b.path)
	if err != nil {
		return b.data
	}
	if st.ModTime().Equal(b.mtime) || (!b.loadedAt.IsZero() && time.Since(b.loadedAt) < bookMinReload) {
		return b.data
	}
	db := b.conn()
	if db == nil {
		return b.data
	}
	d, err := loadBook(db)
	if err != nil {
		b.log("address book error: %v", err)
		return b.data
	}
	b.data, b.mtime, b.loadedAt = d, st.ModTime(), time.Now()
	return d
}

// Device returns the linked account stored in whatsapp.db (JID and push name), if any. Used in --offline mode.
func (b *AddressBook) Device() (jid, pushName string, ok bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	db := b.conn()
	if db == nil {
		return "", "", false
	}
	var j, p sql.NullString
	if err := db.QueryRow("SELECT jid, push_name FROM whatsmeow_device LIMIT 1").Scan(&j, &p); err != nil {
		return "", "", false
	}
	return j.String, p.String, j.String != ""
}

func loadBook(db *sql.DB) (*bookData, error) {
	d := &bookData{names: map[string]string{}, lidUsers: map[string]bool{}, lid2pn: map[string]string{}, pn2lid: map[string]string{}}
	rows, err := db.Query(`SELECT their_jid, COALESCE(first_name, ''), COALESCE(full_name, ''), COALESCE(push_name, ''),
		COALESCE(business_name, '') FROM whatsmeow_contacts`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var jid, first, full, push, biz string
		if err := rows.Scan(&jid, &first, &full, &push, &biz); err != nil {
			rows.Close()
			return nil, err
		}
		user := userOf(jid)
		if strings.HasSuffix(jid, "@lid") {
			d.lidUsers[user] = true
		}
		n := firstNonEmpty(full, first, biz, push)
		if n == "" {
			continue
		}
		if _, seen := d.names[user]; !seen {
			d.order = append(d.order, user)
		}
		d.names[user] = n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows, err = db.Query("SELECT lid, pn FROM whatsmeow_lid_map")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var lid, pn string
		if err := rows.Scan(&lid, &pn); err != nil {
			return nil, err
		}
		d.lid2pn[lid] = pn
		d.pn2lid[pn] = lid
	}
	return d, rows.Err()
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}

// userOf is jid.split('@')[0].
func userOf(jid string) string {
	if i := strings.IndexByte(jid, '@'); i >= 0 {
		return jid[:i]
	}
	return jid
}

func isGroupJID(jid string) bool { return strings.HasSuffix(jid, "@g.us") }

// phoneOf: the phone number behind a JID (LIDs are mapped through whatsmeow_lid_map when known). Port of _phone_of.
func (d *bookData) phoneOf(jid string) string {
	user := userOf(jid)
	if strings.HasSuffix(jid, "@lid") {
		if pn, ok := d.lid2pn[user]; ok {
			return pn
		}
	}
	return user
}

// nameOf: a real name for a chat/contact: the stored one unless it's just a number, else the address book. Port of _name_of.
func (d *bookData) nameOf(jid, stored string) string {
	if stored != "" && !isNumberish(stored) {
		return stored
	}
	if n := d.names[d.phoneOf(jid)]; n != "" {
		return n
	}
	if n := d.names[userOf(jid)]; n != "" {
		return n
	}
	return stored
}

// displayName is nameOf, falling back to the phone number (or LID digits) so there is always something to show.
func (d *bookData) displayName(jid, stored string) string {
	if n := d.nameOf(jid, stored); n != "" {
		return n
	}
	return d.phoneOf(jid)
}

// altJIDs returns jid plus its phone-number/LID twin when the LID map knows it, since the same person can have
// chats and messages stored under either form.
func (d *bookData) altJIDs(jid string) []string {
	out := []string{jid}
	user := userOf(jid)
	switch {
	case strings.HasSuffix(jid, "@lid"):
		if pn := d.lid2pn[user]; pn != "" {
			out = append(out, pn+"@s.whatsapp.net")
		}
	case strings.HasSuffix(jid, "@s.whatsapp.net"):
		if lid := d.pn2lid[user]; lid != "" {
			out = append(out, lid+"@lid")
		}
	}
	return out
}

// personKey identifies a person across their phone/LID JIDs (the phone number when known); groups keep their JID.
func (d *bookData) personKey(jid string) string {
	if isGroupJID(jid) || !strings.Contains(jid, "@") {
		return jid
	}
	return d.phoneOf(jid)
}

// sendableJID is the JID to address a person by: phone@s.whatsapp.net when the phone is known, else the JID as is.
func (d *bookData) sendableJID(jid string) string {
	if strings.HasSuffix(jid, "@lid") {
		if pn := d.lid2pn[userOf(jid)]; pn != "" {
			return pn + "@s.whatsapp.net"
		}
	}
	return jid
}

// isNumberish is Python's stored.replace("+", "").isdigit(): just digits, maybe with a +.
func isNumberish(s string) bool {
	s = strings.ReplaceAll(s, "+", "")
	if s == "" {
		return false
	}
	for _, r := range s {
		if !unicode.IsDigit(r) {
			return false
		}
	}
	return true
}

// norm lowercases and keeps only a-z, 0-9 and spaces. Port of _norm.
func norm(t string) string {
	t = strings.ToLower(t)
	var sb strings.Builder
	for i := 0; i < len(t); i++ {
		c := t[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == ' ' {
			sb.WriteByte(c)
		}
	}
	return sb.String()
}

func digitsOf(s string) string {
	var sb strings.Builder
	for _, r := range s {
		if unicode.IsDigit(r) {
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

// matches: 0 = no match, higher = better. Substring, digits of the JID, or every word of the query close to a
// word in the name (similarity >= 0.75, or a prefix). Port of _matches.
func matches(query, name, jid string) float64 {
	q, n := strings.TrimSpace(norm(query)), norm(name)
	if q == "" {
		return 0
	}
	if digits := digitsOf(query); len([]rune(digits)) >= 6 && strings.Contains(jid, digits) {
		return 1
	}
	if strings.Contains(n, q) || strings.Contains(strings.ReplaceAll(n, " ", ""), strings.ReplaceAll(q, " ", "")) {
		return 1
	}
	words := strings.Fields(n)
	if len(words) == 0 {
		return 0
	}
	var scores []float64
	for _, qw := range strings.Fields(q) {
		if len(qw) < 3 {
			continue
		}
		best := 0.0
		for _, w := range words {
			if r := seqRatio(qw, w); r > best {
				best = r
			}
		}
		for _, w := range words {
			if strings.HasPrefix(w, qw) {
				if best < 0.9 {
					best = 0.9
				}
				break
			}
		}
		scores = append(scores, best)
	}
	if len(scores) == 0 {
		return 0
	}
	lowest := scores[0]
	for _, s := range scores[1:] {
		if s < lowest {
			lowest = s
		}
	}
	if lowest >= 0.75 {
		return lowest
	}
	return 0
}

// isExactName: the query is the whole name (after normalising), e.g. "mom" for "Mom".
func isExactName(query, name string) bool {
	q := strings.Join(strings.Fields(norm(query)), " ")
	return q != "" && q == strings.Join(strings.Fields(norm(name)), " ")
}

// seqRatio is Python's difflib.SequenceMatcher(None, a, b).ratio() (inputs are ASCII after norm).
func seqRatio(a, b string) float64 {
	la, lb := len(a), len(b)
	if la+lb == 0 {
		return 1
	}
	b2j := map[byte][]int{}
	for j := 0; j < lb; j++ {
		b2j[b[j]] = append(b2j[b[j]], j)
	}
	if lb >= 200 { // difflib's autojunk: drop "popular" elements
		ntest := lb/100 + 1
		for c, idx := range b2j {
			if len(idx) > ntest {
				delete(b2j, c)
			}
		}
	}
	type span struct{ alo, ahi, blo, bhi int }
	matched := 0
	queue := []span{{0, la, 0, lb}}
	for len(queue) > 0 {
		s := queue[len(queue)-1]
		queue = queue[:len(queue)-1]
		i, j, k := longestMatch(a, b, b2j, s.alo, s.ahi, s.blo, s.bhi)
		if k == 0 {
			continue
		}
		matched += k
		if s.alo < i && s.blo < j {
			queue = append(queue, span{s.alo, i, s.blo, j})
		}
		if i+k < s.ahi && j+k < s.bhi {
			queue = append(queue, span{i + k, s.ahi, j + k, s.bhi})
		}
	}
	return 2 * float64(matched) / float64(la+lb)
}

// longestMatch is difflib's find_longest_match with no junk.
func longestMatch(a, b string, b2j map[byte][]int, alo, ahi, blo, bhi int) (int, int, int) {
	besti, bestj, bestsize := alo, blo, 0
	j2len := map[int]int{}
	for i := alo; i < ahi; i++ {
		newj2len := map[int]int{}
		for _, j := range b2j[a[i]] {
			if j < blo {
				continue
			}
			if j >= bhi {
				break
			}
			k := j2len[j-1] + 1
			newj2len[j] = k
			if k > bestsize {
				besti, bestj, bestsize = i-k+1, j-k+1, k
			}
		}
		j2len = newj2len
	}
	for besti > alo && bestj > blo && a[besti-1] == b[bestj-1] {
		besti, bestj, bestsize = besti-1, bestj-1, bestsize+1
	}
	for besti+bestsize < ahi && bestj+bestsize < bhi && a[besti+bestsize] == b[bestj+bestsize] {
		bestsize++
	}
	return besti, bestj, bestsize
}
