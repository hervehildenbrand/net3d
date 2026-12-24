package state

import (
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func TestDecodeEpochTime_yearsJSONCannotCarry_areRejected(t *testing.T) {
	const lastSecond = 253_402_300_799 // 9999-12-31T23:59:59Z
	if got := decodeEpochTime(lastSecond); got == nil || got.Year() != 9999 {
		t.Errorf("decodeEpochTime(%d) = %v, want year 9999", uint64(lastSecond), got)
	}
	for _, v := range []uint64{lastSecond + 1, 300_000_000_000, 999_999_999_999} {
		if got := decodeEpochTime(v); got != nil {
			t.Errorf("decodeEpochTime(%d) = %v, want nil", v, got)
		}
	}
	for _, v := range []uint64{1_000_000_000_000, math.MaxInt64, math.MaxInt64 + 1, math.MaxUint64} {
		if got := decodeEpochTime(v); got != nil {
			if _, err := json.Marshal(got); err != nil {
				t.Errorf("decodeEpochTime(%d): %v", v, err)
			}
		}
	}
}

// One NaN or infinity makes encoding/json fail for the whole fleet's answer, so
// no store may keep one, whichever decoder let it through.
func TestApply_nonFiniteFloat_isDroppedByEveryStore(t *testing.T) {
	cases := []struct {
		dom   semantic.Domain
		obs   semantic.Observation
		good  float64
		value func(*Store) *float64
	}{
		{semantic.DomainOptics,
			semantic.Observation{Interface: "et-0/0/0", Field: semantic.OpticRxPower, Extra: &semantic.Scope{Channel: 0}}, -2.5,
			func(st *Store) *float64 {
				optics, _ := st.Optics("d1")
				for _, o := range optics {
					for _, ch := range o.Channels {
						return ch.RxPowerDBm
					}
				}
				return nil
			}},
		{semantic.DomainHardware,
			semantic.Observation{Interface: "Inlet", Field: semantic.CompTempInstant}, 31.5,
			func(st *Store) *float64 {
				hw, _ := st.Hardware("d1")
				return hw.MaxTempC
			}},
		{semantic.DomainPipeline,
			semantic.Observation{Interface: "NPU0", Field: semantic.PipelineResourceUtilPct, NeighborKey: "tcam"}, 95,
			func(st *Store) *float64 {
				p, _ := st.Pipeline("d1")
				return p.MaxResourceUtilizationPct
			}},
	}
	for _, c := range cases {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{Name: "d1", Platform: "openconfig", Domains: []semantic.Domain{c.dom}})
		if c.dom == semantic.DomainOptics {
			st.Apply([]semantic.Observation{{Domain: c.dom, Device: "d1", Interface: c.obs.Interface, Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t0}})
		}
		for _, f := range []float64{c.good, math.NaN(), math.Inf(-1), math.Inf(1)} {
			o := c.obs
			o.Domain, o.Device, o.RecvTS, o.Float = c.dom, "d1", t0, f
			st.Apply([]semantic.Observation{o})
			if got := c.value(st); got == nil || *got != c.good {
				t.Errorf("%s after %v: value = %v, want the last good %v", c.dom, f, got, c.good)
			}
		}
	}
}
