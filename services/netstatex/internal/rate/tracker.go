// Package rate turns cumulative counters into per-second rates with explicit
// handling of first samples, counter resets, telemetry gaps and clock anomalies.
//
// A Tracker follows one counter (for example in-octets of one interface). Feed it
// every sample with the device timestamp of that sample; it returns a rate only
// when two trustworthy samples bracket a plausible interval.
package rate

import "time"

// Outcome tells the caller what happened to the sample.
type Outcome uint8

const (
	// Initializing: no baseline existed; the sample became the baseline. No rate.
	Initializing Outcome = iota
	// OK: a rate was produced (it may be zero).
	OK
	// Folded: the sample arrived less than half an interval after the baseline and was
	// skipped; the baseline is unchanged so the next sample spans a wider window.
	Folded
	// Reset: the counter decreased; the sample became the new baseline. No rate.
	Reset
	// Gap: more than MaxGap elapsed since the baseline and no frozen-timestamp
	// repeat showed the baseline was still current; the sample became the new
	// baseline. No rate is computed across a telemetry gap.
	Gap
	// ClockStep: the timestamp went backwards while the value changed; the sample
	// became the new baseline. No rate.
	ClockStep
)

func (o Outcome) String() string {
	switch o {
	case Initializing:
		return "INITIALIZING"
	case OK:
		return "OK"
	case Folded:
		return "FOLDED"
	case Reset:
		return "RESET"
	case Gap:
		return "GAP"
	case ClockStep:
		return "CLOCK_STEP"
	}
	return "UNKNOWN"
}

// Baseline holds the minimal per-counter state (40 bytes) needed to compute
// rates when interval, maxGap, and cached-counter settings are owned by the
// caller (e.g. a per-interface counter slot).
type Baseline struct {
	prev   uint64
	prevTS time.Time
	has    bool
	// held: a frozen-timestamp repeat arrived since the baseline was set, so the
	// baseline is the counter's last change, not its last sighting.
	held bool
}

// Update feeds one sample with caller-supplied timing parameters. The returned
// rate is in counter units per second and is meaningful only when the outcome is OK.
func (b *Baseline) Update(v uint64, ts time.Time, interval, maxGap time.Duration, cached bool) (float64, Outcome) {
	if !b.has {
		b.set(v, ts)
		return 0, Initializing
	}
	dt := ts.Sub(b.prevTS)
	switch {
	case dt <= 0:
		// Devices that stamp leaves with their last-change time (EOS default) re-send
		// an idle counter with a frozen timestamp: that is zero traffic, not an error.
		// On a cached-counter device the identical pair means the cache has not been
		// refreshed, so fold and let the previous rate stand.
		if v == b.prev {
			if cached {
				return 0, Folded
			}
			if dt == 0 { // a backward step proves nothing about the baseline
				b.held = true
			}
			return 0, OK
		}
		b.set(v, ts)
		return 0, ClockStep
	case v < b.prev:
		b.set(v, ts)
		return 0, Reset
	case dt < interval/2:
		return 0, Folded
	case dt > maxGap && !b.held:
		// A held baseline spans its counter's quiet time, not a telemetry gap: the
		// store drops every baseline when samples stop arriving or the stream drops.
		b.set(v, ts)
		return 0, Gap
	}
	rate := float64(v-b.prev) / dt.Seconds()
	b.set(v, ts)
	return rate, OK
}

// Drop forgets the baseline; the next sample initializes again. Call it when
// telemetry for the device went stale so no rate spans the interruption.
func (b *Baseline) Drop() { b.has = false }

func (b *Baseline) set(v uint64, ts time.Time) {
	b.prev, b.prevTS, b.has, b.held = v, ts, true, false
}

// Tracker holds the baseline of one cumulative counter alongside its timing
// configuration.
type Tracker struct {
	// Interval is the expected sample interval; samples closer than Interval/2 to
	// the baseline are folded.
	Interval time.Duration
	// MaxGap is the largest interval a rate may span; anything larger re-baselines.
	MaxGap time.Duration
	// CachedCounters marks a device that serves counters from a cache refreshed far
	// more slowly than the sample interval, so a repeated value with a repeated
	// timestamp means "no new reading yet", not "no traffic" (IOS XR 25.2.2 refreshes
	// physical interface counters roughly every 45 s). Leave it false for devices that
	// really re-read the counter every interval (EOS).
	CachedCounters bool

	Baseline
}

// Update feeds one sample. The returned rate is in counter units per second and is
// meaningful only when the outcome is OK.
func (t *Tracker) Update(v uint64, ts time.Time) (float64, Outcome) {
	return t.Baseline.Update(v, ts, t.Interval, t.MaxGap, t.CachedCounters)
}
