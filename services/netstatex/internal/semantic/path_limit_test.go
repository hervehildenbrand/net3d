package semantic

import (
	"math"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

func longPath(root string, n int) []*gnmipb.PathElem {
	out := []*gnmipb.PathElem{{Name: root}}
	for len(out) < n {
		out = append(out, &gnmipb.PathElem{Name: "x"})
	}
	return out
}

// Every update is joined with the notification's prefix, so a long prefix times
// many updates once cost gigabytes for a frame of a few megabytes.
func TestNormalize_deepPrefix_isRejectedWithoutPerUpdateAllocations(t *testing.T) {
	const updates = 500
	// The roots with their own notification normalizers, plus the generic ones.
	for _, root := range []string{
		"network-instances", "interfaces", "components", "Sysdb", "ntp", "environment", "optics", "qos", "fib-common", "controller", "drop",
	} {
		n := &gnmipb.Notification{Prefix: &gnmipb.Path{Elem: longPath(root, 2000)}}
		for range updates {
			n.Update = append(n.Update, &gnmipb.Update{Path: &gnmipb.Path{Elem: longPath("leaf", 1)}})
		}
		resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
		var r Result
		allocs := testing.AllocsPerRun(1, func() { r = Normalize("d1", resp, time.Time{}) })
		if r.Unmapped != updates || len(r.Observations) != 0 {
			t.Errorf("%s: unmapped = %d, observations = %d; want %d, 0", root, r.Unmapped, len(r.Observations), updates)
		}
		if allocs > 20 {
			t.Errorf("%s: %v allocations for %d updates, want a constant few", root, allocs, updates)
		}
	}
}

func TestJoinWithPrefix_limit(t *testing.T) {
	pe := longPath("a", 20)
	if got := joinWithPrefix(nil, pe, longPath("b", maxPathElems-20)); len(got) != maxPathElems {
		t.Errorf("a path of exactly the limit has %d elements, want %d", len(got), maxPathElems)
	}
	if got := joinWithPrefix(nil, pe, longPath("b", maxPathElems-19)); got != nil {
		t.Errorf("a path over the limit has %d elements, want none", len(got))
	}
	if got := joinWithPrefix(nil, nil, longPath("b", maxPathElems+1)); got != nil {
		t.Errorf("a long path without a prefix has %d elements, want none", len(got))
	}
	if got := joinWithPrefix(nil, longPath("a", maxPathElems+1), nil); got != nil {
		t.Errorf("a long prefix without a path has %d elements, want none", len(got))
	}
}

// Junos reports a dark lane as -Inf dBm. That is an unknown power, not a broken
// message, and the last good reading must not stay on display.
// Only optical readings are cleared.
func TestNormalize_nonFiniteFloat_clearsTheReading(t *testing.T) {
	path := &gnmipb.Path{Elem: []*gnmipb.PathElem{
		{Name: "components"}, {Name: "component", Key: map[string]string{"name": "xcvr0"}}, {Name: "transceiver"},
		{Name: "physical-channels"}, {Name: "channel", Key: map[string]string{"index": "0"}}, {Name: "state"},
		{Name: "input-power"}, {Name: "instant"},
	}}
	r := Normalize("d1", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Update: []*gnmipb.Update{{Path: path, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: math.Inf(-1)}}}},
	}}}, time.Time{})
	if r.DecodeErrors != 0 || len(r.Observations) != 1 || r.Observations[0].Field != OpticRxPower || !r.Observations[0].Delete {
		t.Fatalf("result = %+v, want one deleting %s observation", r, OpticRxPower)
	}
}
