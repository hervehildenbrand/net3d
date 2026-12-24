package cli

import (
	"bytes"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"testing"
	"text/tabwriter"
	"time"
	"unicode/utf8"

	"github.com/hervehildenbrand/netstatex/internal/state"
)

// tabwriterOracle lays cells out the way the live table did before it had a
// layout of its own, so the bytes a pipe receives never change.
func tabwriterOracle(header []string, rows [][]cell) string {
	var buf bytes.Buffer
	w := tabwriter.NewWriter(&buf, 0, 4, 2, ' ', 0)
	fmt.Fprintln(w, strings.Join(header, "\t"))
	for _, r := range rows {
		texts := make([]string, len(r))
		for i, c := range r {
			texts[i] = c.s
		}
		fmt.Fprintln(w, strings.Join(texts, "\t"))
	}
	_ = w.Flush()
	return buf.String()
}

func TestRender_matchesTabwriter(t *testing.T) {
	header := []string{"DEVICE", "INTERFACE", "RX", "LAST UPDATE"}
	// Already in the default order (sorted by DEVICE) so only layout is under test.
	rows := [][]cell{
		{str("r1"), str("Ethernet1"), str("80.0 kbps"), str("1.2s ago")},
		{str("r1"), str("Ethé"), str("-"), str("")}, // multi-rune, dash, empty last cell
		{str("r3"), str("Management1"), str("562 bps"), str("now")},
		{str("router-two"), str(""), str("1.5 Gbps"), str("-")}, // empty middle cell
	}
	want := tabwriterOracle(header, rows)
	if got := render(header, rows, view{}); got != want {
		t.Errorf("plain render differs from tabwriter:\n got %q\nwant %q", got, want)
	}
	if got := render(header, rows, view{tty: true}); !strings.HasPrefix(got, "\033[H") {
		t.Errorf("tty render should home the cursor first:\n%q", got)
	}
}

func TestSortRows(t *testing.T) {
	kbps := func(v float64) cell { return num(formatBits, &v) }
	rows := func() [][]cell {
		return [][]cell{{str("a"), kbps(1e6)}, {str("b"), str("-")}, {str("c"), kbps(5e3)}, {str("a"), kbps(5e3)}}
	}
	order := func(rs [][]cell) string {
		parts := make([]string, len(rs))
		for i, r := range rs {
			parts[i] = r[0].s + ":" + r[1].s
		}
		return strings.Join(parts, " ")
	}
	cases := []struct {
		name string
		col  int
		desc bool
		want string
	}{
		{"numeric ascending keeps ties in store order and unknown last", 1, false, "c:5.0 kbps a:5.0 kbps a:1.0 Mbps b:-"},
		{"numeric descending still puts unknown last", 1, true, "a:1.0 Mbps c:5.0 kbps a:5.0 kbps b:-"},
		{"string descending", 0, true, "c:5.0 kbps b:- a:1.0 Mbps a:5.0 kbps"},
	}
	for _, tc := range cases {
		rs := rows()
		sortRows(rs, tc.col, tc.desc)
		if got := order(rs); got != tc.want {
			t.Errorf("%s:\n got %s\nwant %s", tc.name, got, tc.want)
		}
	}
	// A time column orders by the instant, not by the "2h0m ago" text.
	base := time.Now()
	times := [][]cell{{str("newer"), when(base.Add(-time.Second))}, {str("never"), when(time.Time{})}, {str("older"), when(base.Add(-2 * time.Hour))}}
	sortRows(times, 1, false)
	if got := times[0][0].s + " " + times[1][0].s + " " + times[2][0].s; got != "older newer never" {
		t.Errorf("time column ascending = %q, want older newer never", got)
	}
}

func TestRender_marker(t *testing.T) {
	header := []string{"DEVICE", "RX"}
	rows := [][]cell{{str("r1"), str("1 bps")}}
	if got := render(header, rows, view{tty: true, col: 1, desc: true}); !strings.Contains(got, "RX ▼") {
		t.Errorf("descending marker missing:\n%q", got)
	}
	if got := render(header, rows, view{tty: true, col: 1}); !strings.Contains(got, "RX ▲") {
		t.Errorf("ascending marker missing:\n%q", got)
	}
	// The marker is a terminal affordance; piped headers keep their bytes.
	if got := render(header, rows, view{col: 1, desc: true}); strings.ContainsAny(got, "▲▼") {
		t.Errorf("marker leaked into non-terminal output:\n%q", got)
	}
	// The header slice is shared across frames and must not accumulate markers.
	if header[1] != "RX" {
		t.Errorf("render mutated the caller's header: %q", header)
	}
}

func TestView_key(t *testing.T) {
	v := view{}
	const ncols = 3
	steps := []struct {
		key      byte
		wantCol  int
		wantDesc bool
		wantQuit bool
	}{
		{'s', 1, false, false},
		{'S', 0, false, false},
		{'S', 2, false, false}, // wraps backwards
		{'s', 0, false, false}, // wraps forwards
		{'r', 0, true, false},
		{'x', 0, true, false},  // unknown keys are ignored
		{0x1b, 0, true, false}, // escape sequences too
		{'\n', 0, true, false}, // Enter on a cooked terminal
		{'r', 0, false, false},
		{'q', 0, false, true},
	}
	for i, st := range steps {
		quit := v.key(st.key, ncols)
		if v.col != st.wantCol || v.desc != st.wantDesc || quit != st.wantQuit {
			t.Fatalf("step %d key %q: col=%d desc=%v quit=%v, want %d %v %v", i, st.key, v.col, v.desc, quit, st.wantCol, st.wantDesc, st.wantQuit)
		}
	}
	// Once the terminal is raw, Ctrl-C arrives as a byte rather than a signal.
	if !(&view{}).key(3, ncols) {
		t.Error("Ctrl-C byte did not quit")
	}
}

func TestRender_tty(t *testing.T) {
	header := []string{"DEVICE", "RX"}
	rows := [][]cell{{str("r1"), str("1 bps")}, {str("r2"), str("-")}}
	out := render(header, rows, view{tty: true})
	if !strings.HasPrefix(out, "\x1b[H") {
		t.Errorf("frame must home the cursor first:\n%q", out)
	}
	if !strings.HasSuffix(out, "\x1b[J") {
		t.Errorf("frame must erase whatever the previous frame left below it:\n%q", out)
	}
	body := strings.TrimSuffix(strings.TrimPrefix(out, "\x1b[H"), "\x1b[J")
	for _, line := range strings.SplitAfter(body, "\n") {
		if line != "" && !strings.HasSuffix(line, "\x1b[K\r\n") {
			t.Errorf("every line must erase to end of line and end CRLF (raw mode has no newline translation): %q", line)
		}
	}
	if !strings.Contains(out, "q quit  s/S sort column  r reverse") {
		t.Errorf("shortcut footer missing:\n%q", out)
	}
	if strings.Contains(out, "\x1b[2J") {
		t.Errorf("full-screen clear flashes between frames; erase per line instead:\n%q", out)
	}
	plain := render(header, rows, view{})
	if strings.ContainsAny(plain, "\x1b\r") || strings.Contains(plain, "q quit") {
		t.Errorf("piped output must stay byte-clean and footer-free:\n%q", plain)
	}
}

func TestCRLFWriter(t *testing.T) {
	var buf bytes.Buffer
	w := crlfWriter{&buf}
	for _, in := range []string{"a\nb\n", "no newline", "\n"} {
		n, err := w.Write([]byte(in))
		// slog treats a short count as a failed write, so report the caller's length.
		if err != nil || n != len(in) {
			t.Errorf("Write(%q) = %d, %v; want %d, nil", in, n, err, len(in))
		}
	}
	if got := buf.String(); got != "a\r\nb\r\nno newline\r\n" {
		t.Errorf("crlfWriter wrote %q", got)
	}
}

// stripANSI removes CSI sequences so a line can be measured as the terminal
// sees it.
var stripANSI = regexp.MustCompile(`\x1b\[[0-9;?]*[a-zA-Z]`)

func TestRender_clip(t *testing.T) {
	header := []string{"DEVICE", "RX"}
	var rows [][]cell
	for i := range 10 {
		v := float64(i) * 1e3
		rows = append(rows, []cell{str(fmt.Sprintf("r%02d", i)), num(formatBits, &v)})
	}
	// A terminal shows what fits and says how much it withheld.
	out := render(header, rows, view{tty: true, height: 8, col: 1, desc: true})
	if !strings.Contains(out, "… 6 more rows") {
		t.Errorf("clipped frame does not say what it withheld:\n%q", out)
	}
	// Clipping happens after sorting, so the top of the chosen order survives.
	if !strings.Contains(out, "r09") || strings.Contains(out, "r00") {
		t.Errorf("clipping dropped the rows the sort put first:\n%q", out)
	}
	if !strings.Contains(out, "q quit") {
		t.Errorf("footer must survive clipping:\n%q", out)
	}
	// An unknown window size means show everything.
	if full := render(header, rows, view{tty: true}); strings.Contains(full, "more rows") || !strings.Contains(full, "r00") {
		t.Errorf("height 0 should not clip:\n%q", full)
	}
	// A narrow window truncates cells instead of wrapping every row.
	narrow := render(header, rows, view{tty: true, width: 12})
	for _, line := range strings.Split(strings.TrimSuffix(narrow, "\x1b[J"), "\r\n") {
		if plain := stripANSI.ReplaceAllString(line, ""); utf8.RuneCountInString(plain) > 12 {
			t.Errorf("line wider than the window: %q", plain)
		}
	}
	// Pipes get every row at full width whatever the numbers say.
	if piped := render(header, rows, view{width: 12, height: 8}); strings.Contains(piped, "more rows") || !strings.Contains(piped, "r00") {
		t.Errorf("non-terminal output must not clip:\n%q", piped)
	}
}

func TestColorEnabled(t *testing.T) {
	cases := []struct {
		noColor string
		tty     bool
		want    bool
	}{
		{"", true, true},
		{"1", true, false},  // NO_COLOR is honoured
		{"", false, false},  // pipes and files stay plain
		{"1", false, false}, //
	}
	for _, tc := range cases {
		t.Setenv("NO_COLOR", tc.noColor)
		if got := colorEnabled(tc.tty); got != tc.want {
			t.Errorf("colorEnabled(tty=%v) with NO_COLOR=%q = %v, want %v", tc.tty, tc.noColor, got, tc.want)
		}
	}
}

func TestRender_colours(t *testing.T) {
	t.Setenv("NO_COLOR", "")
	pct := func(v float64) cell { return num(formatPct, &v) }
	header := []string{"DEVICE", "STATE", "TELEMETRY", "RX%", "RATES"}
	rows := [][]cell{
		{str("r1"), str("UP"), str("LIVE"), pct(10), str("OK")},
		{str("r2"), str("DOWN"), str("STALE"), pct(95), str("INITIALIZING")},
		{str("r3"), str("-"), str("UNKNOWN"), pct(75), str("OK")},
	}
	out := render(header, rows, view{tty: true, color: true})
	for _, want := range []string{
		"\x1b[1mDEVICE",        // headers are bold
		"\x1b[32mUP\x1b[0m",    // a link that is up
		"\x1b[31mDOWN\x1b[0m",  // and one that is not
		"\x1b[31mSTALE\x1b[0m", // telemetry that stopped arriving
		"\x1b[33mUNKNOWN\x1b[0m",
		"\x1b[33mINITIALIZING\x1b[0m",
		"\x1b[33m75.00%\x1b[0m", // busy
		"\x1b[31m95.00%\x1b[0m", // nearly full
	} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in:\n%q", want, out)
		}
	}
	for _, plain := range []string{"LIVE", "OK", "10.00%"} {
		if strings.Contains(out, "m"+plain+"\x1b") {
			t.Errorf("%s is nominal and should not be coloured:\n%q", plain, out)
		}
	}
	// Colour must not move a column: the same frame without it is what stays
	// underneath.
	if got, want := stripANSI.ReplaceAllString(out, ""), stripANSI.ReplaceAllString(render(header, rows, view{tty: true}), ""); got != want {
		t.Errorf("colour changed the layout:\n got %q\nwant %q", got, want)
	}
	if uncoloured := render(header, rows, view{tty: true}); strings.Contains(uncoloured, "\x1b[32m") {
		t.Errorf("colour leaked into an uncoloured frame:\n%q", uncoloured)
	}
	// LLDP presence reads the same way.
	lldp := render([]string{"DEVICE", "STATE"}, [][]cell{{str("r1"), str("PRESENT")}, {str("r2"), str("REMOVED")}}, view{tty: true, color: true})
	if !strings.Contains(lldp, "\x1b[32mPRESENT\x1b[0m") || !strings.Contains(lldp, "\x1b[31mREMOVED\x1b[0m") {
		t.Errorf("neighbour states uncoloured:\n%q", lldp)
	}
}

func TestRender_footerFitsWindow(t *testing.T) {
	header := []string{"DEVICE", "RX"}
	rows := [][]cell{{str("r1"), str("1 bps")}}
	// The footer is the longest fixed text in a frame. Wrapped, it costs a line
	// of the height budget, and the frame walks up the screen every refresh.
	last := func(out string) string {
		lines := strings.Split(strings.TrimSuffix(out, "\x1b[J"), "\r\n")
		for i := len(lines) - 1; i >= 0; i-- {
			if plain := stripANSI.ReplaceAllString(lines[i], ""); plain != "" {
				return plain
			}
		}
		return ""
	}
	full := "q quit  s/S sort column  r reverse  f filter  p problems  d down"
	if got := last(render(header, rows, view{tty: true, width: 20})); got != full[:20] {
		// Shortened, not blanked: the keys that matter most are named first.
		t.Errorf("footer in a 20-column window = %q, want %q", got, full[:20])
	}
	// An unknown window size still gets the whole legend.
	if got := last(render(header, rows, view{tty: true})); got != full {
		t.Errorf("footer at unknown width = %q", got)
	}
}

// filterFixture is one row per interesting case: a healthy port, a port with
// nothing reported yet, a busy port that is down, and a genuinely idle port.
func filterFixture() (header []string, rows [][]cell) {
	f := func(v float64) *float64 { return &v }
	now := time.Now()
	mk := func(dev, name, st, tel string, rx, tx, rxp, txp *float64, rates string) []cell {
		return []cell{str(dev), str(name), str("-"), str("-"), str("-"), str("-"), str("-"), str(st), str(tel),
			num(formatBits, rx), num(formatBits, tx), num(formatPct, rxp), num(formatPct, txp), str(rates), when(now)}
	}
	return ifaceHeader, [][]cell{
		mk("r1", "Management1", "UP", "LIVE", f(80e3), f(40e3), f(12), f(6), "OK"),
		mk("r1", "Ethernet1", "-", "LIVE", nil, nil, nil, nil, "INITIALIZING"),
		mk("r2", "Ethernet2", "DOWN", "STALE", f(320e3), nil, f(95), nil, "OK"),
		mk("r2", "Ethernet3", "UP", "LIVE", f(0), f(0), f(0), f(0), "OK"),
	}
}

func TestParseFilter(t *testing.T) {
	header, rows := filterFixture()
	survivors := func(keep func([]cell) bool) string {
		var out []string
		for _, r := range rows {
			if keep(r) {
				out = append(out, r[1].s)
			}
		}
		return strings.Join(out, " ")
	}
	for _, tc := range []struct{ expr, want string }{
		// Text operators compare what the table shows, case-insensitively.
		{"state=up", "Management1 Ethernet3"},
		{"state=UP", "Management1 Ethernet3"},
		{"state!=up", "Ethernet1 Ethernet2"},
		{"state=-", "Ethernet1"},
		{"interface~ether", "Ethernet1 Ethernet2 Ethernet3"},
		{"device~r2", "Ethernet2 Ethernet3"},
		// Comparisons read what the device reported, and a row with nothing
		// reported never matches one.
		{"rx>100k", "Ethernet2"},
		{"rx>=80000", "Management1 Ethernet2"},
		// Ethernet1 reported no rate at all, so it is not a port carrying zero:
		// the threshold that separates the two is the one that pins the guard.
		{"rx>=0", "Management1 Ethernet2 Ethernet3"},
		{"rx<100k", "Management1 Ethernet3"},
		{"rx>0", "Management1 Ethernet2"},
		{"rx%<=0", "Ethernet3"},
		{"rx%>=70%", "Ethernet2"},
		{"rx<1M", "Management1 Ethernet2 Ethernet3"},
		{"rx<1G", "Management1 Ethernet2 Ethernet3"},
		{"rx<1g", "Management1 Ethernet2 Ethernet3"},
		{"rx > 100k", "Ethernet2"},
		// Every condition must match.
		{"state=up,rx>0", "Management1"},
		{"device~r2,state=up", "Ethernet3"},
		// Equality on a rate column is textual, so it matches the printed text.
		{"rx=80.0 kbps", "Management1"},
		{"rx~kbps", "Management1 Ethernet2"},
		// The split takes the leftmost operator, so the value may contain "=".
		{"device~a=b", ""},
	} {
		keep, err := parseFilter(header, tc.expr)
		if err != nil {
			t.Errorf("%q: %v", tc.expr, err)
			continue
		}
		if got := survivors(keep); got != tc.want {
			t.Errorf("%q kept %q, want %q", tc.expr, got, tc.want)
		}
	}
}

func TestParseFilter_rejects(t *testing.T) {
	for _, tc := range []struct {
		header     []string
		expr, want string
	}{
		{ifaceHeader, "rxx>5", `unknown column "rxx"`},
		{ifaceHeader, "rx", `filter "rx"`},
		{ifaceHeader, "state=", `filter "state="`},
		{ifaceHeader, "rx>1,,state=up", `filter ""`},
		{ifaceHeader, "state!up", `filter "state!up"`},
		{ifaceHeader, "=5", `filter "=5"`},
		{ifaceHeader, "rx>abc", `"abc" is not a number`},
		// ParseFloat accepts these, and every comparison against NaN is false, so
		// the filter would be accepted and then quietly match nothing.
		{ifaceHeader, "rx>NaN", `"NaN" is not a number`},
		{ifaceHeader, "rx>Inf", `"Inf" is not a number`},
		{ifaceHeader, "rx<-inf", `"-inf" is not a number`},
		// A column with no number to compare fails at parse time, which is also
		// what settles the time columns: their cell holds an instant, and the
		// question the operator meant is telemetry=stale.
		{ifaceHeader, "state>5", "holds no number to compare"},
		{ifaceHeader, "lastupdate>5", "holds no number to compare"},
		{ifaceHeader, "telemetry<1", "holds no number to compare"},
		// A column of the other domain is unknown here.
		{lldpHeader, "rx>1", `unknown column "rx"`},
		{lldpHeader, "lastseen>1", "holds no number to compare"},
	} {
		_, err := parseFilter(tc.header, tc.expr)
		if err == nil {
			t.Errorf("%q was accepted", tc.expr)
			continue
		}
		if !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%q: error %q does not mention %q", tc.expr, err, tc.want)
		}
		// lastFrame slices test output from the last "DEVICE", so an error that
		// spelled a column name in capitals would blind every frame assertion.
		if strings.Contains(err.Error(), "DEVICE") {
			t.Errorf("%q: error names a column in capitals: %q", tc.expr, err)
		}
	}
}

func TestParseFilters_orBetweenFlags_andWithinOne(t *testing.T) {
	header, rows := filterFixture()
	// The fixture: Management1 up at 80 kbps, Ethernet1 with nothing reported,
	// Ethernet2 down at 320 kbps, Ethernet3 up and idle at 0 bps.
	keep, err := parseFilters(header, []string{"state=down", "rx<1k"})
	if err != nil {
		t.Fatal(err)
	}
	var kept []string
	for _, r := range rows {
		if keep(r) {
			kept = append(kept, r[1].s)
		}
	}
	if strings.Join(kept, " ") != "Ethernet2 Ethernet3" { // the down port, and the idle one; the unknown rate never matches
		t.Fatalf("kept %v", kept)
	}
	if _, err := parseFilters(header, []string{"state=up", "bogus=1"}); err == nil || !strings.Contains(err.Error(), "bogus") {
		t.Fatalf("second flag's error lost: %v", err)
	}
	one, _ := parseFilters(header, []string{"state=up,rx>100M"})
	single, _ := parseFilter(header, "state=up,rx>100M")
	for _, r := range rows {
		if one(r) != single(r) {
			t.Fatal("one flag must behave exactly like parseFilter")
		}
	}
}

func TestRender_filter(t *testing.T) {
	header, rows := filterFixture()
	onlyR2 := func(r []cell) bool { return r[0].s == "r2" }
	kept := [][]cell{rows[2], rows[3]}

	// A pipe gets the survivors laid out exactly as before, and says nothing
	// about what was hidden.
	if got, want := render(header, rows, view{keep: onlyR2}), tabwriterOracle(header, kept); got != want {
		t.Errorf("filtered plain frame:\n got %q\nwant %q", got, want)
	}
	// Colour is applied by column and row, so a filter that runs too late paints
	// each row with its predecessor's values.
	twoRows := [][]cell{{str("r1"), str("UP")}, {str("r2"), str("DOWN")}}
	col := render([]string{"DEVICE", "STATE"}, twoRows, view{tty: true, color: true, keep: onlyR2})
	if !strings.Contains(col, "\x1b[31mDOWN") || strings.Contains(col, "\x1b[32m") {
		t.Errorf("filtered frame mispainted the surviving row:\n%q", col)
	}
	// The caller's rows outlive the frame: printTable reuses them, and the tests
	// render one fixture several times.
	if len(rows) != 4 || rows[0][1].s != "Management1" || rows[3][1].s != "Ethernet3" {
		t.Errorf("render mutated the caller's rows: %d rows, first %q", len(rows), rows[0][1].s)
	}
	// A terminal says how much of the table it is showing, on the footer, so no
	// line is added and the height budget is unchanged.
	tty := render(header, rows, view{tty: true, keep: onlyR2})
	if !strings.Contains(tty, "2/4 rows") {
		t.Errorf("filtering terminal frame does not say how many rows it kept:\n%q", tty)
	}
	if got, want := strings.Count(tty, "\r\n"), 1+len(kept)+1; got != want {
		t.Errorf("filtered frame has %d lines, want %d (header, rows, footer)", got, want)
	}
	if unfiltered := render(header, rows, view{tty: true}); strings.Contains(unfiltered, "rows") {
		t.Errorf("an unfiltered frame should not count rows:\n%q", unfiltered)
	}
	// The withheld count keeps meaning the height alone.
	var many [][]cell
	for i := range 10 {
		many = append(many, []cell{str(fmt.Sprintf("r%02d", i%2)), str(fmt.Sprintf("i%02d", i))})
	}
	clipped := render([]string{"DEVICE", "INTERFACE"}, many, view{tty: true, height: 8, keep: func(r []cell) bool { return r[0].s == "r00" }})
	if !strings.Contains(clipped, "… 1 more rows") || !strings.Contains(clipped, "5/10 rows") {
		t.Errorf("filter and height must report separately:\n%q", clipped)
	}
}

func TestView_keyFilter(t *testing.T) {
	v := view{col: 3, desc: true}
	if quit := v.key('f', 10); quit || !v.nofilter || v.col != 3 || !v.desc {
		t.Fatalf("f: nofilter=%v col=%d desc=%v quit=%v", v.nofilter, v.col, v.desc, quit)
	}
	if v.key('f', 10); v.nofilter {
		t.Error("a second f did not restore the filter")
	}
	if v.key('x', 10); v.nofilter {
		t.Error("an unrelated key changed the filter")
	}
	if quit := v.key('p', 10); quit || !v.problems || v.col != 3 || !v.desc {
		t.Fatalf("p: problems=%v col=%d desc=%v quit=%v", v.problems, v.col, v.desc, quit)
	}
	if v.key('p', 10); v.problems {
		t.Error("a second p did not leave the preset")
	}
}

func TestRender_filterSuspended(t *testing.T) {
	header, rows := filterFixture()
	onlyR2 := func(r []cell) bool { return r[0].s == "r2" }
	// Suspending the filter shows the whole table again without losing it.
	if got, want := render(header, rows, view{keep: onlyR2, nofilter: true}), render(header, rows, view{}); got != want {
		t.Errorf("suspended filter still hid rows:\n got %q\nwant %q", got, want)
	}
	if got := render(header, rows, view{tty: true, keep: onlyR2, nofilter: true}); strings.Contains(got, "rows") {
		t.Errorf("a suspended filter should not count rows:\n%q", got)
	}
	if got := render(header, rows, view{tty: true, keep: onlyR2}); !strings.Contains(got, "2/4 rows") {
		t.Errorf("an active filter should still count:\n%q", got)
	}
	// The footer names the key that gets the table back.
	if got := render(header, rows, view{tty: true}); !strings.Contains(got, "f filter") {
		t.Errorf("footer does not name the filter key:\n%q", got)
	}
}

func TestProblemRows(t *testing.T) {
	pct := func(v float64) cell { return num(formatPct, &v) }
	// DEVICE INTERFACE DESCRIPTION NEIGHBOR TYPE MTU FLAPS STATE TELEMETRY RX TX RX% TX% RATES LAST UPDATE
	row := func(st, tel, rates string, util float64) []cell {
		return []cell{str("r1"), str("Ethernet1"), str("-"), str("-"), str("-"), str("-"), str("-"), str(st), str(tel), str("-"), str("-"), pct(util), str("-"), str(rates), str("-")}
	}
	for _, tc := range []struct {
		name string
		row  []cell
		want bool
	}{
		// Green is nominal: a healthy port is not a problem, which is what a
		// preset defined as "anything the colours touch" would get wrong.
		{"healthy", row("UP", "LIVE", "OK", 10), false},
		{"link down", row("DOWN", "LIVE", "OK", 10), true},
		{"telemetry stopped", row("UP", "STALE", "OK", 10), true},
		{"telemetry unknown", row("UP", "UNKNOWN", "OK", 10), true},
		{"rates warming up", row("UP", "LIVE", "INITIALIZING", 10), true},
		// The platform cannot count this port (ACX5448): nothing to fix, so no colour.
		{"no port counters on this platform", row("UP", "LIVE", "UNSUPPORTED", 0), false},
		{"busy", row("UP", "LIVE", "OK", 70), true},
		{"nearly full", row("UP", "LIVE", "OK", 95), true},
		{"just under busy", row("UP", "LIVE", "OK", 69.99), false},
		// A row that reported nothing at all is not painted, so it is not the
		// preset's business either.
		{"nothing reported", []cell{str("r1"), str("Ethernet1"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-"), str("-")}, false},
	} {
		if got := problem(ifaceHeader, tc.row); got != tc.want {
			t.Errorf("%s: problem = %v, want %v", tc.name, got, tc.want)
		}
	}
	// Neighbours read the same way.
	lldp := func(st string) []cell {
		return []cell{str("r1"), str("Ethernet1"), str("peer"), str("Et1"), str("00:11"), str(st), str("LIVE"), str("-")}
	}
	if problem(lldpHeader, lldp("PRESENT")) {
		t.Error("a present neighbour is not a problem")
	}
	if !problem(lldpHeader, lldp("REMOVED")) {
		t.Error("a neighbour that went away is a problem")
	}
}

func TestRender_problems(t *testing.T) {
	header, rows := filterFixture()
	// Ethernet1 is INITIALIZING and Ethernet2 is DOWN and STALE; the healthy and
	// the idle port are not the operator's problem.
	got := render(header, rows, view{tty: true, problems: true})
	if !strings.Contains(got, "Ethernet1") || !strings.Contains(got, "Ethernet2") {
		t.Errorf("preset dropped a row that needs attention:\n%q", got)
	}
	if strings.Contains(got, "Management1") || strings.Contains(got, "Ethernet3") {
		t.Errorf("preset kept a healthy row:\n%q", got)
	}
	if !strings.Contains(got, "2/4 rows") || !strings.Contains(got, "p problems") {
		t.Errorf("preset frame does not report itself:\n%q", got)
	}
	// The preset composes with a filter rather than replacing it.
	both := render(header, rows, view{tty: true, problems: true, keep: func(r []cell) bool { return r[0].s == "r2" }})
	if !strings.Contains(both, "Ethernet2") || strings.Contains(both, "Ethernet1") {
		t.Errorf("filter and preset should both apply:\n%q", both)
	}
	// Suspending the filter leaves the preset in charge.
	v := view{tty: true, problems: true, keep: func(r []cell) bool { return r[0].s == "r2" }, nofilter: true}
	if got := render(header, rows, v); !strings.Contains(got, "Ethernet1") || strings.Contains(got, "Management1") {
		t.Errorf("f should suspend only the filter:\n%q", got)
	}
}

func TestIfaceRow_metadataColumns_textNumericAndDashWhenUnknown(t *testing.T) {
	for i, want := range []string{"DEVICE", "INTERFACE", "DESCRIPTION", "NEIGHBOR", "TYPE", "MTU", "FLAPS", "STATE"} {
		if ifaceHeader[i] != want {
			t.Fatalf("column %d = %q, want %q", i, ifaceHeader[i], want)
		}
	}
	mtu, flaps := uint64(9214), uint64(3)
	row := ifaceRow(state.InterfaceState{Device: "r1", Name: "Ethernet1", Description: strings.Repeat("x", 40),
		Type: "ethernetCsmacd", MTU: &mtu, CarrierTransitions: &flaps}, "-")
	if row[2].s != strings.Repeat("x", 24) || row[4].s != "ethernetCsmacd" || row[5].s != "9214" || row[6].s != "3" {
		t.Errorf("cells = %q %q %q %q", row[2].s, row[4].s, row[5].s, row[6].s)
	}
	if !row[5].num || row[5].n != 9214 || !row[6].num || row[6].n != 3 {
		t.Errorf("mtu and flaps must sort and compare as numbers: %+v %+v", row[5], row[6])
	}
	bare := ifaceRow(state.InterfaceState{Device: "r1", Name: "Ethernet1"}, "-")
	for _, i := range []int{2, 3, 4, 5, 6} {
		if bare[i].s != "-" || bare[i].num {
			t.Errorf("unknown column %d = %+v, want a plain -", i, bare[i])
		}
	}
	for _, name := range []string{"description", "neighbor", "type", "mtu", "flaps"} {
		if _, err := column(ifaceHeader, name); err != nil {
			t.Errorf("%s must be a sort and filter name: %v", name, err)
		}
	}
	if !numericColumn("MTU") || !numericColumn("FLAPS") || numericColumn("TYPE") || numericColumn("DESCRIPTION") {
		t.Error("mtu and flaps compare as numbers, description and type as text")
	}
}

func TestOpticRow_worstLaneAndLOS(t *testing.T) {
	if got := strings.Join(headerFor("optics"), " "); got != "DEVICE INTERFACE FORM VENDOR PART RX DBM TX DBM LOS TELEMETRY LAST UPDATE" {
		t.Fatalf("header = %q", got)
	}
	f := func(v float64) *float64 { return &v }
	b := func(v bool) *bool { return &v }
	o := state.Optic{Device: "r1", Interface: "Ethernet53", FormFactor: "QSFP28", Vendor: "V", VendorPart: "P", TelemetryState: state.Live,
		Channels: []state.OpticChannel{{Index: 0, RxPowerDBm: f(-1.2), TxPowerDBm: f(0.5), RxLOS: b(false)}, {Index: 1, RxPowerDBm: f(-7.9), RxLOS: b(true)}}}
	row := opticRow(o)
	if row[5].s != "-7.90" || row[5].n != -7.9 || row[6].s != "0.50" || row[7].s != "yes" {
		t.Fatalf("row = %+v", row)
	}
	if !numericColumn("RX DBM") || !numericColumn("TX DBM") {
		t.Fatal("dBm columns must compare as numbers")
	}
	if got := paint("LOS", str("yes"), "yes"); got != sgr("31", "yes") {
		t.Fatalf("LOS not painted red: %q", got)
	}
	if row := opticRow(state.Optic{Device: "r1", Interface: "Ethernet1"}); row[5].s != "-" || row[7].s != "-" {
		t.Fatalf("no lanes: %+v", row)
	}
}

func TestISISRow_andHeader(t *testing.T) {
	if got := strings.Join(headerFor("isis"), " "); got != "DEVICE INTERFACE LEVEL NEIGHBOR NEIGHBOR IPV4 STATE TELEMETRY UP SINCE LAST UPDATE" {
		t.Fatalf("header = %q", got)
	}
	ip4 := "10.0.0.1"
	up := time.Unix(1700000000, 0)
	row := isisRow(state.ISISAdjacency{Device: "r1", Interface: "et-0/0/2.0", Level: 2, SystemID: "0000.0000.0001",
		State: "UP", NeighborIPv4: &ip4, UpSince: &up, TelemetryState: state.Live})
	if row[0].s != "r1" || row[1].s != "et-0/0/2.0" || row[2].s != "2" || row[3].s != "0000.0000.0001" || row[4].s != "10.0.0.1" ||
		row[5].s != "UP" || row[6].s != string(state.Live) {
		t.Fatalf("row = %+v", row)
	}
	if !row[2].num || row[2].n != 2 {
		t.Fatalf("LEVEL must sort and compare as a number: %+v", row[2])
	}
	if !numericColumn("LEVEL") {
		t.Error("LEVEL must be a numeric column")
	}
	if _, err := column(headerFor("isis"), "neighbor"); err != nil {
		t.Errorf("neighbor must be a sort and filter name: %v", err)
	}
	// Part 2 fills in the hostname when the LSDB topology knows one.
	hostname := "lab-ptx10k-1"
	named := isisRow(state.ISISAdjacency{Device: "r1", Interface: "et-0/0/2.0", Level: 2, SystemID: "0000.0000.0001",
		State: "UP", NeighborHostname: &hostname})
	if named[3].s != "lab-ptx10k-1" {
		t.Fatalf("NEIGHBOR must show the hostname when known: %+v", named)
	}
	bare := isisRow(state.ISISAdjacency{Device: "r1", Interface: "et-0/0/2.0", Level: 1, SystemID: "0000.0000.0002", State: "INIT"})
	if bare[3].s != "0000.0000.0002" {
		t.Fatalf("NEIGHBOR must fall back to the system-id when the hostname is unknown: %+v", bare)
	}
	if bare[4].s != "-" || bare[7].s != "-" {
		t.Fatalf("unknown neighbour ipv4 / up-since = %+v", bare)
	}
	if got := paint("STATE", str("INIT"), "INIT"); got != sgr("33", "INIT") {
		t.Fatalf("INIT not painted yellow: %q", got)
	}
	if got := paint("STATE", str("FAILED"), "FAILED"); got != sgr("31", "FAILED") {
		t.Fatalf("FAILED not painted red: %q", got)
	}
}

func TestISISNodeRow_andHeader(t *testing.T) {
	if got := strings.Join(headerFor("isis-nodes"), " "); got != "HOSTNAME SYSTEM ID ROUTER ID NODE SID LABEL SRGB ALGORITHMS SOURCES" {
		t.Fatalf("header = %q", got)
	}
	for _, h := range headerFor("isis-nodes") {
		if strings.ContainsAny(h, "=!~<>") {
			t.Errorf("column name %q must not contain = ! ~ < >", h)
		}
	}
	label := uint64(917503)
	row := isisNodeRow(state.ISISNode{
		SystemID: "0000.0000.0001", Hostname: "lab-ptx10k-1", RouterID: "192.0.2.1",
		SRGB: []state.LabelBlock{{Base: 900000, Range: 65536}}, SRAlgorithms: []string{"0"},
		PrefixSIDs: []state.PrefixSID{{Prefix: "192.0.2.1/32", Index: 1, Label: &label}, {Prefix: "192.0.2.2/32", Index: 2}},
		Sources:    []string{"lab-rr-002", "lab-rr-001"},
	})
	if row[0].s != "lab-ptx10k-1" || row[1].s != "0000.0000.0001" || row[2].s != "192.0.2.1" {
		t.Fatalf("hostname/system-id/router-id: %+v", row)
	}
	if row[3].s != "1,2" {
		t.Fatalf("NODE SID must comma-join every prefix-SID's index: %+v", row[3])
	}
	if row[4].s != "917503," {
		t.Fatalf("LABEL must comma-join labels, a nil label rendering empty: %+v", row[4])
	}
	if row[5].s != "900000/65536" {
		t.Fatalf("SRGB: %+v", row[5])
	}
	if row[6].s != "0" || row[7].s != "lab-rr-002,lab-rr-001" {
		t.Fatalf("algorithms/sources: %+v", row)
	}
	bare := isisNodeRow(state.ISISNode{SystemID: "0000.0000.0002"})
	if bare[0].s != "0000.0000.0002" {
		t.Fatalf("HOSTNAME must fall back to the system-id when unknown: %+v", bare)
	}
	if bare[2].s != "-" {
		t.Fatalf("unknown router-id: %+v", bare)
	}
	if bare[3].s != "" || bare[4].s != "" {
		t.Fatalf("NODE SID/LABEL must be empty cells when the node carries no prefix-SIDs: %+v", bare)
	}
}

func TestISISLinkRow_andHeader(t *testing.T) {
	if got := strings.Join(headerFor("isis-links"), " "); got != "A B A METRIC B METRIC A ADJ-SIDS B ADJ-SIDS TWO-WAY" {
		t.Fatalf("header = %q", got)
	}
	for _, h := range headerFor("isis-links") {
		if strings.ContainsAny(h, "=!~<>") {
			t.Errorf("column name %q must not contain = ! ~ < >", h)
		}
	}
	if !numericColumn("A METRIC") || !numericColumn("B METRIC") {
		t.Fatal("A METRIC and B METRIC must be numeric columns")
	}
	metric := uint64(10)
	label := uint64(16003)
	row := isisLinkRow(state.ISISLink{
		A: state.ISISLinkEnd{SystemID: "0000.0000.0001", Hostname: "lab-ptx10k-1", Metric: &metric,
			AdjSIDs: []state.AdjSID{{Value: 16003, Label: &label}}},
		B:      state.ISISLinkEnd{SystemID: "0000.0000.0002"},
		TwoWay: true,
	})
	if row[0].s != "lab-ptx10k-1" || row[1].s != "0000.0000.0002" {
		t.Fatalf("A must show the hostname, B fall back to the system-id: %+v", row)
	}
	if row[2].s != "10" || !row[2].num || row[2].n != 10 {
		t.Fatalf("A METRIC must render and sort as a number: %+v", row[2])
	}
	if row[3].s != "-" {
		t.Fatalf("B METRIC must be - when that end does not advertise the link: %+v", row[3])
	}
	if row[4].s != "16003" {
		t.Fatalf("A ADJ-SIDS: %+v", row[4])
	}
	if row[5].s != "" {
		t.Fatalf("B ADJ-SIDS must be empty when B advertises none: %+v", row[5])
	}
	if row[6].s != "yes" {
		t.Fatalf("TWO-WAY: %+v", row[6])
	}
	oneWay := isisLinkRow(state.ISISLink{A: state.ISISLinkEnd{SystemID: "0000.0000.0003"}, B: state.ISISLinkEnd{SystemID: "0000.0000.0004"}})
	if oneWay[6].s != "no" {
		t.Fatalf("TWO-WAY false: %+v", oneWay[6])
	}
}

func TestLinkRow_andHeader(t *testing.T) {
	h := headerFor("links")
	if strings.Join(h, " ") != "DEVICE INTERFACE REMOTE DEVICE REMOTE INTERFACE REMOTE SYSTEM STATE CONFIRMED LAST SEEN" {
		t.Fatalf("links header = %v", h)
	}
	row := linkRow(state.Link{A: state.LinkEnd{Device: "r1", Interface: "Ethernet1"}, B: state.LinkEnd{SystemName: "oob"}, State: state.Present})
	if row[2].s != "-" || row[3].s != "-" || row[4].s != "oob" || row[6].s != "no" {
		t.Fatalf("row = %+v", row)
	}
}

func TestOSPFRow_numericChangesAndTransientStateColors(t *testing.T) {
	if got := strings.Join(headerFor("ospf"), " "); got != "DEVICE VRF INTERFACE AREA NEIGHBOR STATE CHANGES TELEMETRY LAST UPDATE" {
		t.Fatalf("ospf header = %q", got)
	}
	if _, err := column(headerFor("ospf"), "vrf"); err != nil {
		t.Fatalf("vrf must be a sort and filter column: %v", err)
	}
	if numericColumn("VRF") {
		t.Error("VRF must not be a numeric column")
	}
	defRow := ospfRow(state.OSPFAdjacency{Device: "eos1", Interface: "Ethernet49/1", Area: "0.0.0.0", NeighborRouterID: "198.51.100.11", State: "FULL", TelemetryState: state.Live})
	if defRow[0].s != "eos1" || defRow[1].s != "-" || defRow[2].s != "Ethernet49/1" {
		t.Fatalf("default VRF ospfRow = %+v", defRow)
	}
	vrfRow := ospfRow(state.OSPFAdjacency{Device: "eos1", NetworkInstance: "VRF_A", Interface: "Ethernet49/1", Area: "0.0.0.0", NeighborRouterID: "198.51.100.11", State: "FULL", TelemetryState: state.Live})
	if vrfRow[1].s != "VRF_A" || vrfRow[2].s != "Ethernet49/1" {
		t.Fatalf("non-default VRF ospfRow = %+v", vrfRow)
	}
	if !numericColumn("CHANGES") {
		t.Error("CHANGES must be a numeric column so -filter changes>0 works")
	}
	for _, st := range []string{"ATTEMPT", "EXCHANGE_START", "EXCHANGE", "LOADING"} {
		if got := paint("STATE", cell{s: st}, st); !strings.Contains(got, "\x1b[33m") {
			t.Errorf("paint(STATE, %q) = %q, want yellow warning color", st, got)
		}
	}
}

func TestIfaceRow_neighborColumnAfterDescription(t *testing.T) {
	if h := headerFor("interface"); h[3] != "NEIGHBOR" {
		t.Fatalf("interface header = %v, want NEIGHBOR at index 3", h)
	}
	i := state.InterfaceState{Device: "r1", Name: "Ethernet1"}
	if row := ifaceRow(i, "-"); row[3].s != "-" || row[3].num {
		t.Errorf("a port with no neighbour = %+v, want a plain -", row[3])
	}
	if row := ifaceRow(i, "leaf02 Ethernet2"); row[3].s != "leaf02 Ethernet2" {
		t.Errorf("neighbour cell = %q", row[3].s)
	}
	// The column holds a name, not a quantity: it sorts and filters as text.
	if numericColumn("NEIGHBOR") {
		t.Error("NEIGHBOR must not be a numeric column")
	}
	if _, err := column(ifaceHeader, "neighbor"); err != nil {
		t.Errorf("neighbor must be a sort and filter name: %v", err)
	}
}

func TestNeighborText_presentOnlyPerInterface(t *testing.T) {
	got := neighborText([]state.LLDPNeighbor{
		{LocalInterface: "Ethernet1", RemoteSystemName: "leaf02", PortID: "Ethernet2", NeighborState: state.Present},
		// A neighbour that went away must never read as connected.
		{LocalInterface: "Ethernet3", RemoteSystemName: "leaf03", PortID: "Ethernet2", NeighborState: state.Removed},
		// Two on one port are both listed, in a stable order.
		{LocalInterface: "Ethernet4", RemoteSystemName: "b", PortID: "Ethernet9", NeighborState: state.Present},
		{LocalInterface: "Ethernet4", RemoteSystemName: "a", PortID: "Ethernet8", NeighborState: state.Present},
		// No system name advertised: the chassis id identifies the far end.
		{LocalInterface: "Ethernet5", ChassisID: "aa:bb:cc:dd:ee:ff", PortID: "Ethernet7", NeighborState: state.Present},
		// A long name is clipped like a description, so the port stays visible.
		{LocalInterface: "Ethernet6", RemoteSystemName: strings.Repeat("x", 40), PortID: "Ethernet7", NeighborState: state.Present},
	})
	want := map[string]string{
		"Ethernet1": "leaf02 Ethernet2",
		"Ethernet4": "a Ethernet8, b Ethernet9",
		"Ethernet5": "aa:bb:cc:dd:ee:ff Ethernet7",
		"Ethernet6": strings.Repeat("x", 24) + " Ethernet7",
	}
	if !maps.Equal(got, want) {
		t.Fatalf("neighborText = %v, want %v", got, want)
	}
}

func TestKey_dTogglesDown(t *testing.T) {
	v := view{col: 3, desc: true}
	if quit := v.key('d', 10); quit || !v.down || v.col != 3 || !v.desc {
		t.Fatalf("d: down=%v col=%d desc=%v quit=%v", v.down, v.col, v.desc, quit)
	}
	if v.key('d', 10); v.down {
		t.Error("a second d did not hide the ports that are not UP again")
	}
	if v.key('x', 10); v.down {
		t.Error("an unrelated key revealed the hidden ports")
	}
}

// The interface table opens on the ports that are UP; d reveals the rest. The
// hide composes with -filter and with the problems preset rather than
// replacing either, and f suspends only the -filter expression.
func TestRowFilter_hidesNotUpUnlessDown(t *testing.T) {
	header, rows := filterFixture()
	// Two more ports off the healthy row: STATE says one is absent, and the
	// other is UP but its TELEMETRY is one the colours flag.
	variant := func(name string, col int, c cell) []cell {
		r := slices.Clone(rows[0])
		r[1], r[col] = str(name), c
		return r
	}
	state, telemetry := 7, 8
	rows = append(rows, variant("Ethernet4", state, str("NOT_PRESENT")), variant("Ethernet5", telemetry, str("STALE")))
	upOnly, err := parseCond(header, "state=up")
	if err != nil {
		t.Fatalf("state=up: %v", err)
	}
	onlyR2 := func(r []cell) bool { return r[0].s == "r2" }
	survivors := func(v view) string {
		keep := v.rowFilter(header)
		var out []string
		for _, r := range rows {
			if keep == nil || keep(r) {
				out = append(out, r[1].s)
			}
		}
		return strings.Join(out, " ")
	}
	all := "Management1 Ethernet1 Ethernet2 Ethernet3 Ethernet4 Ethernet5"
	up := "Management1 Ethernet3 Ethernet5"
	for _, tc := range []struct {
		name string
		v    view
		want string
	}{
		// Every state but UP is hidden, the unknown dash included.
		{"hidden by default", view{upOnly: upOnly}, up},
		{"d shows them", view{upOnly: upOnly, down: true}, all},
		{"filter and hide compose", view{upOnly: upOnly, keep: onlyR2}, "Ethernet3"},
		{"f suspends only the filter", view{upOnly: upOnly, keep: onlyR2, nofilter: true}, up},
		{"the hide wins over the preset", view{upOnly: upOnly, problems: true}, "Ethernet5"},
		{"another table hides nothing", view{}, all},
	} {
		if got := survivors(tc.v); got != tc.want {
			t.Errorf("%s: kept %q, want %q", tc.name, got, tc.want)
		}
	}
	// The hide alone is a filter, so the frame says how much it holds back.
	if got := render(header, rows, view{tty: true, upOnly: upOnly}); !strings.Contains(got, "3/6 rows") {
		t.Errorf("the default hide does not count the rows it hid:\n%q", got)
	}
}
