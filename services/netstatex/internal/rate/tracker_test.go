package rate

import (
	"math"
	"testing"
	"time"
	"unsafe"
)

var t0 = time.Date(2026, 9, 1, 21, 0, 0, 0, time.UTC)

func newTracker() *Tracker {
	return &Tracker{Interval: time.Second, MaxGap: 5 * time.Second}
}

func approx(t *testing.T, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-6*math.Max(1, math.Abs(want)) {
		t.Fatalf("rate = %v, want %v", got, want)
	}
}

func TestUpdate_firstSample_initializing(t *testing.T) {
	tr := newTracker()
	rate, out := tr.Update(1000, t0)
	if out != Initializing || rate != 0 {
		t.Fatalf("got (%v, %v), want (0, Initializing)", rate, out)
	}
}

func TestUpdate_secondSample_exactRate(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	rate, out := tr.Update(2000, t0.Add(1037*time.Millisecond))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, rate, 1000/1.037)
}

func TestUpdate_capturedNumbers(t *testing.T) {
	// 5470 octets over 1.001 s on Management1 while pinging.
	tr := newTracker()
	tr.Update(762_300_000, t0)
	rate, out := tr.Update(762_305_470, t0.Add(1001*time.Millisecond))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, rate*8, 5470*8/1.001)
}

func TestUpdate_unchangedValue_isZeroRateNotNull(t *testing.T) {
	tr := newTracker()
	tr.Update(500, t0)
	rate, out := tr.Update(500, t0.Add(time.Second))
	if out != OK || rate != 0 {
		t.Fatalf("got (%v, %v), want (0, OK)", rate, out)
	}
}

func TestUpdate_frozenTimestampUnchangedValue_isZeroRate(t *testing.T) {
	// EOS "last change time" semantics: idle counters are re-sent every second
	// with the same timestamp. That is 0 bps, not an invalid sample.
	tr := newTracker()
	tr.Update(500, t0)
	for i := 0; i < 3; i++ {
		rate, out := tr.Update(500, t0)
		if out != OK || rate != 0 {
			t.Fatalf("sample %d: got (%v, %v), want (0, OK)", i, rate, out)
		}
	}
	// Traffic resumes: the delta spans the whole idle period since the last change.
	rate, out := tr.Update(1500, t0.Add(4*time.Second))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, rate, 1000.0/4)
}

func TestUpdate_backwardClockStep_rebaselinesSilentlyThenRecovers(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	tr.Update(2000, t0.Add(time.Second))
	// Device clock steps back 30 s while the counter keeps growing.
	rate, out := tr.Update(3000, t0.Add(-29*time.Second))
	if out != ClockStep || rate != 0 {
		t.Fatalf("got (%v, %v), want (0, ClockStep)", rate, out)
	}
	rate, out = tr.Update(4000, t0.Add(-28*time.Second))
	if out != OK {
		t.Fatalf("outcome after step = %v, want OK", out)
	}
	approx(t, rate, 1000)
}

func TestUpdate_counterReset_noSpikeThenRecovers(t *testing.T) {
	tr := newTracker()
	tr.Update(1_000_000, t0)
	tr.Update(1_001_000, t0.Add(time.Second))
	rate, out := tr.Update(200, t0.Add(2*time.Second)) // reset to a small non-zero value
	if out != Reset || rate != 0 {
		t.Fatalf("got (%v, %v), want (0, Reset)", rate, out)
	}
	rate, out = tr.Update(1200, t0.Add(3*time.Second))
	if out != OK {
		t.Fatalf("outcome after reset = %v, want OK", out)
	}
	approx(t, rate, 1000)
}

func TestUpdate_32bitWrap_treatedAsReset(t *testing.T) {
	tr := newTracker()
	tr.Update(math.MaxUint32-10, t0)
	_, out := tr.Update(5, t0.Add(time.Second))
	if out != Reset {
		t.Fatalf("outcome = %v, want Reset", out)
	}
}

func TestUpdate_tinyDelta_foldedKeepsBaseline(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	// First periodic sample 50 ms after the initial-sync value: fold, no 20x spike.
	rate, out := tr.Update(1050, t0.Add(50*time.Millisecond))
	if out != Folded || rate != 0 {
		t.Fatalf("got (%v, %v), want (0, Folded)", rate, out)
	}
	// Next sample is computed against the original baseline.
	rate, out = tr.Update(2000, t0.Add(1050*time.Millisecond))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, rate, 1000/1.05)
}

func TestUpdate_gapAboveMaxGap_rebaselines(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	rate, out := tr.Update(9000, t0.Add(6*time.Second))
	if out != Gap || rate != 0 {
		t.Fatalf("got (%v, %v), want (0, Gap)", rate, out)
	}
	rate, out = tr.Update(10000, t0.Add(7*time.Second))
	if out != OK {
		t.Fatalf("outcome after gap = %v, want OK", out)
	}
	approx(t, rate, 1000)
}

func TestUpdate_gapEqualToMaxGap_computes(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	rate, out := tr.Update(6000, t0.Add(5*time.Second))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, rate, 1000)
}

func TestUpdate_forwardClockJump_noDeltaOverHours(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	tr.Update(2000, t0.Add(time.Second))
	_, out := tr.Update(3000, t0.Add(time.Hour))
	if out != Gap {
		t.Fatalf("outcome = %v, want Gap", out)
	}
}

func TestUpdate_burstOfFiveSamples_fourRates(t *testing.T) {
	tr := newTracker()
	var oks int
	for i := 0; i < 5; i++ {
		_, out := tr.Update(uint64(1000*i), t0.Add(time.Duration(i)*time.Second))
		if out == OK {
			oks++
		}
	}
	if oks != 4 {
		t.Fatalf("OK outcomes = %d, want 4", oks)
	}
}

func TestDrop_nextSampleInitializes(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	tr.Update(2000, t0.Add(time.Second))
	tr.Drop()
	_, out := tr.Update(3000, t0.Add(2*time.Second))
	if out != Initializing {
		t.Fatalf("outcome after Drop = %v, want Initializing", out)
	}
	rate, out := tr.Update(4000, t0.Add(3*time.Second))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, rate, 1000)
}

func TestUpdate_uint64NearMax_exact(t *testing.T) {
	tr := newTracker()
	tr.Update(math.MaxUint64-2000, t0)
	rate, out := tr.Update(math.MaxUint64-1000, t0.Add(time.Second))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, rate, 1000)
}

func TestOutcome_String(t *testing.T) {
	if Initializing.String() != "INITIALIZING" || OK.String() != "OK" {
		t.Fatalf("unexpected strings: %q %q", Initializing.String(), OK.String())
	}
}

func TestOutcome_String_allValues(t *testing.T) {
	want := map[Outcome]string{Initializing: "INITIALIZING", OK: "OK", Folded: "FOLDED", Reset: "RESET", Gap: "GAP", ClockStep: "CLOCK_STEP", Outcome(99): "UNKNOWN"}
	for o, s := range want {
		if o.String() != s {
			t.Errorf("%d.String() = %q, want %q", o, o.String(), s)
		}
	}
}

// A device that serves counters from a cache re-sends the previous value with the
// previous timestamp until the cache refreshes. IOS XR 25.2.2 repeats one
// reading for 45 s at a time. Reading that as idle would report 0 bps for 45 of
// every 46 seconds, so the duplicate must fold and leave the previous rate standing.
func TestUpdate_cachedCounters_duplicateSampleFoldsInsteadOfReadingZero(t *testing.T) {
	tr := &Tracker{Interval: time.Second, MaxGap: 60 * time.Second, CachedCounters: true}
	tr.Update(1_000_000, t0)
	first, out := tr.Update(2_000_000, t0.Add(time.Second))
	if out != OK {
		t.Fatalf("second sample outcome = %v, want OK", out)
	}
	approx(t, first, 1_000_000)
	for i := 0; i < 44; i++ {
		r, out := tr.Update(2_000_000, t0.Add(time.Second))
		if out != Folded || r != 0 {
			t.Fatalf("duplicate %d: got (%v, %v), want (0, Folded)", i, r, out)
		}
	}
	// The cache refreshes: one real reading spanning the whole stale window.
	r, out := tr.Update(2_000_000+45_000_000, t0.Add(46*time.Second))
	if out != OK {
		t.Fatalf("refresh outcome = %v, want OK", out)
	}
	approx(t, r, 1_000_000)
}

// EOS stamps an idle counter with its last-change time and keeps sampling it every
// second, so for that platform the same duplicate genuinely means zero traffic.
func TestUpdate_withoutCachedCounters_duplicateSampleIsZeroTraffic(t *testing.T) {
	tr := newTracker()
	tr.Update(1000, t0)
	r, out := tr.Update(1000, t0)
	if out != OK || r != 0 {
		t.Fatalf("got (%v, %v), want (0, OK)", r, out)
	}
}

// A sporadic counter on a last-change-timestamp device (EOS) is re-sent
// every second with a frozen timestamp, then changes with a timestamp more than
// MaxGap later. The repeats show the baseline was still current, so the change
// yields one rate over the span since the last change instead of a Gap.
func TestUpdate_frozenRepeatsThenChangeBeyondMaxGap_givesRate(t *testing.T) {
	tr := newTracker()
	tr.Update(5, t0)
	for i := 0; i < 29; i++ {
		if r, out := tr.Update(5, t0); out != OK || r != 0 {
			t.Fatalf("repeat %d: got (%v, %v), want (0, OK)", i, r, out)
		}
	}
	r, out := tr.Update(105, t0.Add(30*time.Second))
	if out != OK {
		t.Fatalf("outcome = %v, want OK", out)
	}
	approx(t, r, 100.0/30)
	if r, out := tr.Update(105, t0.Add(30*time.Second)); out != OK || r != 0 {
		t.Fatalf("after burst: got (%v, %v), want (0, OK)", r, out)
	}
}

// Without a frozen repeat since the baseline nothing shows the baseline was held:
// the rule for a gap stands.
func TestUpdate_changeBeyondMaxGapAfterEarlierRepeat_isGap(t *testing.T) {
	tr := newTracker()
	tr.Update(5, t0)
	tr.Update(5, t0)                          // held
	tr.Update(6, t0.Add(time.Second))         // new baseline, not yet held
	_, out := tr.Update(7, t0.Add(time.Hour)) // forward jump with no repeat since
	if out != Gap {
		t.Fatalf("outcome = %v, want Gap", out)
	}
}

// The cached-counter fold is unchanged: its repeats mean "no new reading", so they
// never vouch for the baseline across MaxGap.
func TestUpdate_cachedCounters_repeatsDoNotBridgeMaxGap(t *testing.T) {
	tr := &Tracker{Interval: time.Second, MaxGap: 60 * time.Second, CachedCounters: true}
	tr.Update(1000, t0)
	tr.Update(1000, t0)
	_, out := tr.Update(2000, t0.Add(90*time.Second))
	if out != Gap {
		t.Fatalf("outcome = %v, want Gap", out)
	}
}

// A same-value sample stamped before the baseline is a backward clock step, not a
// frozen-timestamp repeat: it must not vouch for the baseline across MaxGap.
func TestUpdate_backwardStepRepeat_doesNotBridgeMaxGap(t *testing.T) {
	tr := newTracker()
	tr.Update(5, t0)
	if r, out := tr.Update(5, t0.Add(-time.Second)); out != OK || r != 0 {
		t.Fatalf("backward repeat: got (%v, %v), want (0, OK)", r, out)
	}
	if _, out := tr.Update(7, t0.Add(time.Hour)); out != Gap {
		t.Fatalf("outcome = %v, want Gap", out)
	}
}

func TestBaseline_compactLayoutAndDirectUpdate(t *testing.T) {
	if sz := unsafe.Sizeof(Baseline{}); sz != 40 {
		t.Fatalf("unsafe.Sizeof(Baseline{}) = %d, want 40", sz)
	}
	var b Baseline
	if r, out := b.Update(100, t0, time.Second, 5*time.Second, false); out != Initializing || r != 0 {
		t.Fatalf("first = (%v, %v), want (0, Initializing)", r, out)
	}
	if r, out := b.Update(600, t0.Add(time.Second), time.Second, 5*time.Second, false); out != OK || r != 500 {
		t.Fatalf("second = (%v, %v), want (500, OK)", r, out)
	}
	b.Drop()
	if _, out := b.Update(700, t0.Add(2*time.Second), time.Second, 5*time.Second, false); out != Initializing {
		t.Fatalf("after Drop = %v, want Initializing", out)
	}
}
