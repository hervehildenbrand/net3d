package cli

import (
	"bytes"
	"cmp"
	"context"
	"fmt"
	"io"
	"math"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/hervehildenbrand/netstatex/internal/state"
)

// cell is one entry of the live table: the text shown and, for numeric and
// time columns, the value it sorts by. An unknown value renders as "-".
type cell struct {
	s   string
	n   float64
	num bool
}

func str(s string) cell { return cell{s: s} }

// num formats a nil-able measurement and keeps its value for sorting.
func num(format func(*float64) string, v *float64) cell {
	c := cell{s: format(v)}
	if v != nil {
		c.n, c.num = *v, true
	}
	return c
}

// count renders a nil-able device counter and keeps its value for sorting.
func count(v *uint64) cell {
	if v == nil {
		return str("-")
	}
	return cell{s: strconv.FormatUint(*v, 10), n: float64(*v), num: true}
}

// when renders an instant as "… ago" but sorts by the instant itself.
func when(t time.Time) cell {
	return cell{s: ago(t), n: float64(t.UnixMilli()), num: !t.IsZero()}
}

// view is what the operator sees of the live table beyond its rows.
type view struct {
	tty           bool // stdout is a terminal: frames redraw in place
	color         bool
	col           int // column the rows are sorted by
	desc          bool
	width, height int               // terminal window, 0 when unknown
	keep          func([]cell) bool // -filter, nil when every row is shown
	nofilter      bool              // the filter is suspended, not forgotten
	problems      bool              // keep only the rows the colours flag
	upOnly        func([]cell) bool // hide the ports that are not UP, nil but on the interface table
	down          bool              // the operator asked for the ports that are not UP
}

// problem reports whether a row is one the operator should look at. It asks
// paint, so the preset and the colours can never drift apart: red is broken or
// nearly full and yellow is not yet known or worth a look, while green is
// nominal. Painting empty text returns exactly the wrapper, so the comparison
// is an equality rather than a search for a code inside the cell.
func problem(names []string, row []cell) bool {
	for i, c := range row {
		switch paint(names[i], c, "") {
		case sgr("31", ""), sgr("33", ""):
			return true
		}
	}
	return false
}

// rowFilter is the predicate for this frame, or nil when every row is shown.
// The toggles are independent and a row must satisfy all of them, so a device
// filter and the preset together give one site's problems, and neither of them
// brings back the ports the interface table hides until d is pressed.
func (v view) rowFilter(names []string) func([]cell) bool {
	var conds []func([]cell) bool
	if v.keep != nil && !v.nofilter {
		conds = append(conds, v.keep)
	}
	if v.problems {
		conds = append(conds, func(r []cell) bool { return problem(names, r) })
	}
	if v.upOnly != nil && !v.down {
		conds = append(conds, v.upOnly)
	}
	if len(conds) == 0 {
		return nil
	}
	return func(r []cell) bool {
		for _, cond := range conds {
			if !cond(r) {
				return false
			}
		}
		return true
	}
}

// colorEnabled reports whether the frame may use colour: only on a terminal,
// and never when the operator has set NO_COLOR.
func colorEnabled(tty bool) bool { return tty && os.Getenv("NO_COLOR") == "" }

func sgr(code, s string) string { return "\x1b[" + code + "m" + s + "\x1b[0m" }

// paint colours a cell by what its column means. Only the states an operator
// would act on are coloured, so colour marks the exceptions rather than
// decorating the table: green is nominal, red is broken or nearly full, yellow
// is not yet known or worth a look. The eight basic codes stay legible on both
// dark and light terminals.
func paint(column string, c cell, text string) string {
	switch column {
	case "STATE", "TELEMETRY", "RATES":
		switch c.s {
		case "UP", "PRESENT", "FULL", "TWO_WAY":
			return sgr("32", text)
		case "DOWN", "REMOVED", "STALE", "FAILED":
			return sgr("31", text)
		case "UNKNOWN", "INITIALIZING", "INIT", "ATTEMPT", "EXCHANGE_START", "EXCHANGE", "LOADING":
			return sgr("33", text)
		}
	case "RX%", "TX%":
		switch {
		case c.num && c.n >= 90:
			return sgr("31", text)
		case c.num && c.n >= 70:
			return sgr("33", text)
		}
	case "LOS":
		if c.s == "yes" {
			return sgr("31", text)
		}
	}
	return text
}

// key applies one keystroke and reports whether the operator asked to quit.
// Anything unlisted, escape sequences and Enter included, is ignored.
func (v *view) key(b byte, ncols int) (quit bool) {
	switch b {
	case 'q', 3: // Ctrl-C is a byte, not a signal, once the terminal is raw
		return true
	case 's':
		v.col = (v.col + 1) % ncols
	case 'S':
		v.col = (v.col + ncols - 1) % ncols
	case 'r':
		v.desc = !v.desc
	case 'f':
		v.nofilter = !v.nofilter
	case 'p':
		v.problems = !v.problems
	case 'd':
		v.down = !v.down
	}
	return false
}

// crlfWriter turns "\n" into "\r\n" for the engine's log lines while the
// terminal is raw: with newline translation off they would stair-step down
// the screen. It reports the caller's length so slog never sees a short write.
type crlfWriter struct{ w io.Writer }

func (c crlfWriter) Write(p []byte) (int, error) {
	_, err := c.w.Write(bytes.ReplaceAll(p, []byte("\n"), []byte("\r\n")))
	return len(p), err
}

// readKeys delivers r one byte at a time until ctx ends or r fails. A nil
// reader yields a nil channel, which a select never picks.
func readKeys(ctx context.Context, r io.Reader) <-chan byte {
	if r == nil {
		return nil
	}
	ch := make(chan byte)
	go func() {
		buf := make([]byte, 1)
		for {
			n, err := r.Read(buf)
			if n == 1 {
				select {
				case ch <- buf[0]:
				case <-ctx.Done():
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	return ch
}

var (
	ifaceHeader    = []string{"DEVICE", "INTERFACE", "DESCRIPTION", "NEIGHBOR", "TYPE", "MTU", "FLAPS", "STATE", "TELEMETRY", "RX", "TX", "RX%", "TX%", "RATES", "LAST UPDATE"}
	lldpHeader     = []string{"DEVICE", "LOCAL", "NEIGHBOR", "REMOTE PORT", "CHASSIS ID", "STATE", "TELEMETRY", "LAST SEEN"}
	opticHeader    = []string{"DEVICE", "INTERFACE", "FORM", "VENDOR", "PART", "RX DBM", "TX DBM", "LOS", "TELEMETRY", "LAST UPDATE"}
	linkHeader     = []string{"DEVICE", "INTERFACE", "REMOTE DEVICE", "REMOTE INTERFACE", "REMOTE SYSTEM", "STATE", "CONFIRMED", "LAST SEEN"}
	isisHeader     = []string{"DEVICE", "INTERFACE", "LEVEL", "NEIGHBOR", "NEIGHBOR IPV4", "STATE", "TELEMETRY", "UP SINCE", "LAST UPDATE"}
	isisNodeHeader = []string{"HOSTNAME", "SYSTEM ID", "ROUTER ID", "NODE SID", "LABEL", "SRGB", "ALGORITHMS", "SOURCES"}
	isisLinkHeader = []string{"A", "B", "A METRIC", "B METRIC", "A ADJ-SIDS", "B ADJ-SIDS", "TWO-WAY"}
	ospfHeader     = []string{"DEVICE", "VRF", "INTERFACE", "AREA", "NEIGHBOR", "STATE", "CHANGES", "TELEMETRY", "LAST UPDATE"}
	bfdHeader      = []string{"DEVICE", "INTERFACE", "DISC", "STATE", "LOCAL DIAG", "FLAPS", "LAST FAILURE", "PROTOCOLS", "TELEMETRY"}
)

func headerFor(domain string) []string {
	switch domain {
	case "lldp":
		return lldpHeader
	case "optics":
		return opticHeader
	case "links":
		return linkHeader
	case "isis":
		return isisHeader
	case "isis-nodes":
		return isisNodeHeader
	case "isis-links":
		return isisLinkHeader
	case "ospf":
		return ospfHeader
	case "bfd":
		return bfdHeader
	}
	return ifaceHeader
}

// sortKey is the name a column goes by on the command line: its header,
// lower-cased, without spaces (rx%, lastupdate, remoteport).
func sortKey(header string) string {
	return strings.ToLower(strings.ReplaceAll(header, " ", ""))
}

// column resolves a name typed on the command line to its position in this
// domain's header, listing the legal names when it cannot. The names stay lower
// case: a message spelling one in capitals would be mistaken for a table header.
func column(header []string, name string) (int, error) {
	want := strings.ToLower(strings.TrimSpace(name))
	if i := slices.IndexFunc(header, func(h string) bool { return sortKey(h) == want }); i >= 0 {
		return i, nil
	}
	names := make([]string, len(header))
	for i, h := range header {
		names[i] = sortKey(h)
	}
	return 0, fmt.Errorf("unknown column %q (%s)", name, strings.Join(names, ", "))
}

// numericColumn is the allowlist for the comparison operators: the columns whose
// cell carries a quantity. Everything else compares as text, the time columns
// included, because their cell holds an absolute instant and render has no clock
// to measure it against.
func numericColumn(header string) bool {
	switch header {
	case "RX", "TX", "RX%", "TX%", "MTU", "FLAPS", "CHANGES", "RX DBM", "TX DBM", "LEVEL", "A METRIC", "B METRIC":
		return true
	}
	return false
}

// parseNum reads a filter value: an optional trailing percent sign, then k, M or
// G multiplying by the decimal steps formatBits prints. Here m means mega.
func parseNum(s string) (float64, error) {
	body, mult := strings.TrimSuffix(s, "%"), 1.0
	if body != "" {
		switch body[len(body)-1] {
		case 'k', 'K':
			body, mult = body[:len(body)-1], 1e3
		case 'm', 'M':
			body, mult = body[:len(body)-1], 1e6
		case 'g', 'G':
			body, mult = body[:len(body)-1], 1e9
		}
	}
	// ParseFloat also accepts NaN and the infinities. Every comparison against
	// NaN is false, so such a filter would be taken and then match nothing.
	v, err := strconv.ParseFloat(body, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, fmt.Errorf("%q is not a number (k, M and G multiply; a bare number is bits per second)", s)
	}
	return v * mult, nil
}

// parseCond compiles one <column><op><value> term. The operator is the first of
// = ! ~ < > in the term, widened when an = follows: no column name contains any
// of them, so the leftmost one always ends the column and a value may hold an =.
func parseCond(header []string, term string) (func([]cell) bool, error) {
	form := fmt.Errorf("filter %q: expected <column><op><value>, one of = != ~ > >= < <=", term)
	i := strings.IndexAny(term, "=!~<>")
	if i < 0 {
		return nil, form
	}
	op := term[i : i+1]
	if i+1 < len(term) && term[i+1] == '=' && (op == "!" || op == "<" || op == ">") {
		op = term[i : i+2]
	}
	name, val := strings.TrimSpace(term[:i]), strings.TrimSpace(term[i+len(op):])
	if name == "" || val == "" || op == "!" {
		return nil, form
	}
	col, err := column(header, name)
	if err != nil {
		return nil, err
	}
	// Text operators compare what the table shows, so state=up finds UP and
	// rx=- finds the rows a comparison would drop.
	switch op {
	case "=":
		return func(r []cell) bool { return strings.EqualFold(r[col].s, val) }, nil
	case "!=":
		return func(r []cell) bool { return !strings.EqualFold(r[col].s, val) }, nil
	case "~":
		needle := strings.ToLower(val)
		return func(r []cell) bool { return strings.Contains(strings.ToLower(r[col].s), needle) }, nil
	}
	// Comparisons read what the device reported.
	if !numericColumn(header[col]) {
		return nil, fmt.Errorf("filter %q: %s holds no number to compare; use = != or ~ (telemetry=stale finds what stopped updating)", term, sortKey(header[col]))
	}
	n, err := parseNum(val)
	if err != nil {
		return nil, fmt.Errorf("filter %q: %w", term, err)
	}
	// The num test is load-bearing: without it an unknown rate compares equal to
	// a genuine 0 bps, so a row that reported nothing never matches.
	switch op {
	case ">":
		return func(r []cell) bool { return r[col].num && r[col].n > n }, nil
	case ">=":
		return func(r []cell) bool { return r[col].num && r[col].n >= n }, nil
	case "<":
		return func(r []cell) bool { return r[col].num && r[col].n < n }, nil
	}
	return func(r []cell) bool { return r[col].num && r[col].n <= n }, nil
}

// parseFilter compiles the -filter expression into one predicate: every
// comma-separated condition must match.
func parseFilter(header []string, expr string) (func([]cell) bool, error) {
	var conds []func([]cell) bool
	for term := range strings.SplitSeq(expr, ",") {
		cond, err := parseCond(header, term)
		if err != nil {
			return nil, err
		}
		conds = append(conds, cond)
	}
	return func(r []cell) bool {
		for _, cond := range conds {
			if !cond(r) {
				return false
			}
		}
		return true
	}, nil
}

// parseFilters compiles several -filter flags into one predicate: a row is
// kept when any flag matches, and within one flag every comma-separated
// condition must match. So commas are "and", repeating the flag is "or".
func parseFilters(header []string, exprs []string) (func([]cell) bool, error) {
	alts := make([]func([]cell) bool, 0, len(exprs))
	for _, e := range exprs {
		f, err := parseFilter(header, e)
		if err != nil {
			return nil, err
		}
		alts = append(alts, f)
	}
	return func(r []cell) bool {
		for _, f := range alts {
			if f(r) {
				return true
			}
		}
		return false
	}, nil
}

// neighborText renders, per local interface, the LLDP neighbours seen on it as
// "<system name> <remote port>": the name is clipped like a description so the
// port stays visible, and a neighbour that advertised no name is identified by
// its chassis id. Only PRESENT neighbours are listed, so a neighbour that went
// away never reads as connected, and several on one port are all listed, in a
// stable order, rather than one of them standing for the others.
func neighborText(ns []state.LLDPNeighbor) map[string]string {
	texts := map[string][]string{}
	for _, n := range ns {
		if n.NeighborState != state.Present {
			continue
		}
		name := n.RemoteSystemName
		if name == "" {
			name = n.ChassisID
		}
		texts[n.LocalInterface] = append(texts[n.LocalInterface], clip(name, 24)+" "+n.PortID)
	}
	out := make(map[string]string, len(texts))
	for iface, t := range texts {
		slices.Sort(t) // by name, then port: the separator sorts below any name
		out[iface] = strings.Join(t, ", ")
	}
	return out
}

func ifaceRow(i state.InterfaceState, neighbor string) []cell {
	return []cell{str(i.Device), str(i.Name), str(clip(orDash(i.Description), 24)), str(neighbor), str(orDash(i.Type)), count(i.MTU), count(i.CarrierTransitions),
		str(orDash(i.OperState)), str(string(i.TelemetryState)),
		num(formatBits, i.RxBps), num(formatBits, i.TxBps), num(formatPct, i.RxUtilization), num(formatPct, i.TxUtilization),
		str(string(i.RateState)), when(i.LastUpdate)}
}

func lldpRow(n state.LLDPNeighbor) []cell {
	return []cell{str(n.Device), str(n.LocalInterface), str(orDash(n.RemoteSystemName)), str(n.PortID), str(n.ChassisID),
		str(string(n.NeighborState)), str(string(n.TelemetryState)), when(n.LastSeen)}
}

// opticRow shows the worst lane: the lowest power and any loss of signal.
func opticRow(o state.Optic) []cell {
	var rx, tx *float64
	los := "-"
	for _, l := range o.Channels {
		if l.RxPowerDBm != nil && (rx == nil || *l.RxPowerDBm < *rx) {
			rx = l.RxPowerDBm
		}
		if l.TxPowerDBm != nil && (tx == nil || *l.TxPowerDBm < *tx) {
			tx = l.TxPowerDBm
		}
		if l.RxLOS != nil {
			if *l.RxLOS {
				los = "yes"
			} else if los == "-" {
				los = "no"
			}
		}
	}
	return []cell{str(o.Device), str(o.Interface), str(orDash(o.FormFactor)), str(orDash(o.Vendor)), str(orDash(o.VendorPart)),
		num(formatDBm, rx), num(formatDBm, tx), str(los), str(string(o.TelemetryState)), when(o.LastUpdate)}
}

// linkRow shows one adjacency as device A sees it. A far end the join could
// not resolve to a monitored device renders as a dash, so a half link is
// visibly half rather than silently blank.
func linkRow(l state.Link) []cell {
	confirmed := "no"
	if l.Confirmed {
		confirmed = "yes"
	}
	return []cell{str(l.A.Device), str(l.A.Interface), str(orDash(l.B.Device)), str(orDash(l.B.Interface)), str(orDash(l.B.SystemName)),
		str(string(l.State)), str(confirmed), when(l.LastSeen)}
}

// isisRow shows one adjacency. NEIGHBOR shows the hostname the LSDB topology
// (Part 2) knows for the system-id, falling back to the system-id itself;
// LEVEL is always known, since it is part of the key.
func isisRow(a state.ISISAdjacency) []cell {
	ip4 := "-"
	if a.NeighborIPv4 != nil {
		ip4 = *a.NeighborIPv4
	}
	var upSince time.Time
	if a.UpSince != nil {
		upSince = *a.UpSince
	}
	neighbor := a.SystemID
	if a.NeighborHostname != nil && *a.NeighborHostname != "" {
		neighbor = *a.NeighborHostname
	}
	return []cell{str(a.Device), str(a.Interface), cell{s: strconv.Itoa(a.Level), n: float64(a.Level), num: true}, str(neighbor), str(ip4),
		str(a.State), str(string(a.TelemetryState)), when(upSince), when(a.LastUpdate)}
}

// hostnameOr is hostname, or systemID when the hostname is unknown; every
// isis-nodes/isis-links identity cell falls back this way.
func hostnameOr(hostname, systemID string) string {
	if hostname == "" {
		return systemID
	}
	return hostname
}

// isisNodeRow shows one merged IS-IS node. NODE SID and LABEL are
// comma-joined across the node's prefix-SIDs, in lockstep: a nil label
// renders as an empty entry at that position, and a node with no prefix-SIDs
// renders both cells empty.
func isisNodeRow(n state.ISISNode) []cell {
	sids := make([]string, len(n.PrefixSIDs))
	labels := make([]string, len(n.PrefixSIDs))
	for i, p := range n.PrefixSIDs {
		sids[i] = strconv.FormatUint(p.Index, 10)
		if p.Label != nil {
			labels[i] = strconv.FormatUint(*p.Label, 10)
		}
	}
	srgb := make([]string, len(n.SRGB))
	for i, b := range n.SRGB {
		srgb[i] = strconv.FormatUint(b.Base, 10) + "/" + strconv.FormatUint(b.Range, 10)
	}
	return []cell{str(hostnameOr(n.Hostname, n.SystemID)), str(n.SystemID), str(orDash(n.RouterID)),
		str(strings.Join(sids, ",")), str(strings.Join(labels, ",")), str(strings.Join(srgb, ",")),
		str(strings.Join(n.SRAlgorithms, ",")), str(strings.Join(n.Sources, ","))}
}

// adjSIDValues renders one link end's adj-SIDs as their comma-joined values.
func adjSIDValues(sids []state.AdjSID) string {
	vs := make([]string, len(sids))
	for i, a := range sids {
		vs[i] = strconv.FormatUint(a.Value, 10)
	}
	return strings.Join(vs, ",")
}

// isisLinkRow shows one undirected IS-IS link. A METRIC/B METRIC are - when
// that end does not advertise the link.
func isisLinkRow(l state.ISISLink) []cell {
	twoWay := "no"
	if l.TwoWay {
		twoWay = "yes"
	}
	return []cell{str(hostnameOr(l.A.Hostname, l.A.SystemID)), str(hostnameOr(l.B.Hostname, l.B.SystemID)),
		count(l.A.Metric), count(l.B.Metric), str(adjSIDValues(l.A.AdjSIDs)), str(adjSIDValues(l.B.AdjSIDs)), str(twoWay)}
}

func bfdRow(b state.BFDSession) []cell {
	var lastFail time.Time
	if b.LastFailureTime != nil {
		lastFail = *b.LastFailureTime
	}
	protos := "-"
	if len(b.SubscribedProtocols) > 0 {
		protos = strings.Join(b.SubscribedProtocols, ",")
	}
	return []cell{str(b.Device), str(b.Interface), str(b.LocalDiscriminator), str(b.SessionState),
		str(orDash(b.LocalDiagnosticCode)), count(b.FailureTransitions), when(lastFail), str(protos), str(string(b.TelemetryState))}
}

func ospfRow(a state.OSPFAdjacency) []cell {
	return []cell{str(a.Device), str(orDash(a.NetworkInstance)), str(a.Interface), str(a.Area), str(a.NeighborRouterID), str(a.State),
		count(a.StateChanges), str(string(a.TelemetryState)), when(a.LastUpdate)}
}

func formatDBm(v *float64) string {
	if v == nil {
		return "-"
	}
	return fmt.Sprintf("%.2f", *v)
}

// sortRows orders rows by one column, stably, so ties keep the store's
// device-then-name order. Unknown values sit at the bottom either way: a wall
// of dashes on top of a descending top-talkers view helps nobody.
func sortRows(rows [][]cell, col int, desc bool) {
	slices.SortStableFunc(rows, func(a, b []cell) int {
		x, y := a[col], b[col]
		if (x.s == "-") != (y.s == "-") {
			if x.s == "-" {
				return 1
			}
			return -1
		}
		var c int
		if x.num && y.num {
			c = cmp.Compare(x.n, y.n)
		} else {
			c = strings.Compare(x.s, y.s)
		}
		if desc {
			return -c
		}
		return c
	})
}

// clip truncates s to w runes, leaving it alone when the window is unknown.
// Row cells are already fitted as they are written; this is for the fixed lines
// under the table, which would otherwise wrap, cost a line of the height budget
// and walk the frame up the screen on every refresh.
func clip(s string, w int) string {
	if w <= 0 || utf8.RuneCountInString(s) <= w {
		return s
	}
	return string([]rune(s)[:w])
}

// render lays the table out the way text/tabwriter did: left-aligned, a
// two-space gutter after every column but the last, widths measured in runes
// of the plain text. Pipes and redirects therefore receive the same bytes as
// before. A terminal gets a frame that redraws in place, a direction marker on
// the sorted header, and a footer naming the keys.
func render(header []string, rows [][]cell, v view) string {
	names := header // headers before the sort marker: what paint switches on
	header = slices.Clone(header)
	if v.tty {
		marker := " ▲"
		if v.desc {
			marker = " ▼"
		}
		header[v.col] += marker
	}
	// Filter before the sort, and on a copy: colour is applied per column and
	// row, so a row dropped later would paint its successors with its own values,
	// and the caller reuses its rows across frames.
	total, kept := len(rows), len(rows)
	keep := v.rowFilter(names)
	if keep != nil {
		rows = slices.DeleteFunc(slices.Clone(rows), func(r []cell) bool { return !keep(r) })
		kept = len(rows)
	}
	sortRows(rows, v.col, v.desc)
	// Keep what fits: a frame taller than the window scrolls its own header and
	// footer away every refresh. Four lines go to the header, the count below,
	// the footer, and one spare so the trailing CRLF never scrolls.
	more := 0
	if v.tty && v.height > 4 && len(rows) > v.height-4 {
		more = len(rows) - (v.height - 4)
		rows = rows[:v.height-4]
	}
	lines := make([][]string, 0, len(rows)+1)
	lines = append(lines, header)
	for _, r := range rows {
		texts := make([]string, len(r))
		for i, c := range r {
			texts[i] = c.s
		}
		lines = append(lines, texts)
	}
	widths := make([]int, len(header))
	for _, line := range lines {
		for i, s := range line {
			widths[i] = max(widths[i], utf8.RuneCountInString(s))
		}
	}
	var b strings.Builder
	nl := "\n"
	if v.tty {
		// Home the cursor, erase each line as it is rewritten, then erase what
		// the previous frame left below: nothing blanks between clear and
		// repaint, and log lines that landed under the footer are wiped. CRLF
		// because raw mode turns the terminal's newline translation off; on a
		// cooked terminal the extra CR is a no-op.
		b.WriteString("\x1b[H")
		nl = "\x1b[K\r\n"
	}
	for j, line := range lines {
		col := 0
		for i, s := range line {
			w := utf8.RuneCountInString(s)
			pad := 0
			if i < len(line)-1 {
				pad = widths[i] + 2 - w
			}
			// Truncate rather than wrap: a wrapped row costs two lines of the
			// height budget and pushes the footer off the screen.
			if v.tty && v.width > 0 && col+w+pad > v.width {
				room := max(0, v.width-col)
				if w > room {
					s, w = string([]rune(s)[:room]), room
				}
				pad = min(pad, room-w)
			}
			// Colour wraps the text only, after its width is settled, so the
			// codes can never move a column.
			text := s
			if v.color {
				if j == 0 {
					text = sgr("1", s)
				} else {
					text = paint(names[i], rows[j-1][i], s)
				}
			}
			b.WriteString(text)
			b.WriteString(strings.Repeat(" ", pad))
			col += w + pad
		}
		b.WriteString(nl)
	}
	if more > 0 {
		b.WriteString(clip(fmt.Sprintf("… %d more rows", more), v.width) + nl)
	}
	if v.tty {
		foot := "q quit  s/S sort column  r reverse  f filter  p problems  d down"
		if keep != nil {
			foot += fmt.Sprintf("  %d/%d rows", kept, total)
		}
		b.WriteString(clip(foot, v.width) + nl + "\x1b[J")
	}
	return b.String()
}
