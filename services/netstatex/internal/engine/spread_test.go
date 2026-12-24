package engine

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/config"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

// subscribeTimes records when each stream, by its first path element, subscribes.
type subscribeTimes struct {
	mu sync.Mutex
	at map[string][]time.Time
}

func (s *subscribeTimes) handler(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
	s.mu.Lock()
	s.at[first(req)] = append(s.at[first(req)], time.Now())
	s.mu.Unlock()
	_ = send(gnmitest.Sync())
	<-ctx.Done()
	return nil
}

// since returns how long after start each stream of that name subscribed, in order.
func (s *subscribeTimes) since(name string, start time.Time) []time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []time.Duration
	for _, t := range s.at[name] {
		out = append(out, t.Sub(start))
	}
	slices.Sort(out)
	return out
}

func (s *subscribeTimes) reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.at = map[string][]time.Time{}
}

// spreadConfig has n devices running the interface stream, lldp (ON_CHANGE on
// EOS) and the sampled resources stream ("system"), the last every interval.
func spreadConfig(t *testing.T, addr string, n int, every string) *config.Config {
	t.Helper()
	t.Setenv("NSX_TEST_PW", "pw")
	var b strings.Builder
	b.WriteString("telemetry:\n  stale_after: 60s\n  interface_sample_interval: 1s\n  domains:\n")
	for _, d := range []string{"optics", "system", "hardware", "bfd", "alarms", "ntp"} {
		fmt.Fprintf(&b, "    %s: { enabled: false }\n", d)
	}
	fmt.Fprintf(&b, "    resources: { sample_interval: %s }\ndevices:\n", every)
	for i := range n {
		fmt.Fprintf(&b, "  - { name: sw%d, address: '%s-%d', platform: arista-eos, auth: { username: u, password_env: NSX_TEST_PW } }\n", i, addr, i)
	}
	cfg, err := config.Parse(strings.NewReader(b.String()))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func spreadEngine(t *testing.T, cfg *config.Config, srv *gnmitest.Server, opts ...Option) *Engine {
	t.Helper()
	allOpts := append([]Option{WithStartupStagger(0, 0)}, opts...)
	allOpts = append(allOpts, WithDialOptions(srv.DialOptions()))
	e, err := New(cfg, &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)), allOpts...)
	if err != nil {
		t.Fatal(err)
	}
	return e
}

// wantSpread checks got[i] >= i × step: a lower bound, so a slow machine cannot fail it.
func wantSpread(t *testing.T, got []time.Duration, step time.Duration) {
	t.Helper()
	for i, d := range got {
		if d < time.Duration(i)*step {
			t.Errorf("subscription %d after %v, want at least %v (all: %v)", i, d, time.Duration(i)*step, got)
		}
	}
}

func TestEngine_sampleSpread_spreadsSampledStreamsAndOnlyThose(t *testing.T) {
	const devices, spread = 5, time.Second
	srv := gnmitest.New(t)
	rec := &subscribeTimes{at: map[string][]time.Time{}}
	srv.OnSubscribe = rec.handler
	e := spreadEngine(t, spreadConfig(t, srv.Address(), devices, "30s"), srv, WithSampleSpread(spread))
	start := time.Now()
	run(t, e)
	waitFor(t, func() bool { return len(rec.since("system", start)) == devices }, "every sampled stream")

	sampled := rec.since("system", start)
	wantSpread(t, sampled, spread/devices)
	for _, name := range []string{"interfaces", "lldp"} {
		got := rec.since(name, start)
		if len(got) != devices || got[devices-1] >= sampled[devices-1] {
			t.Errorf("%s subscribed at %v, want all %d right away", name, got, devices)
		}
	}
}

func TestEngine_sampleSpread_neverExceedsTheSampleInterval(t *testing.T) {
	// Spreading a 1 s stream over an hour would delay its first data for nothing.
	srv := gnmitest.New(t)
	rec := &subscribeTimes{at: map[string][]time.Time{}}
	srv.OnSubscribe = rec.handler
	e := spreadEngine(t, spreadConfig(t, srv.Address(), 3, "1s"), srv, WithSampleSpread(time.Hour))
	start := time.Now()
	run(t, e)
	waitFor(t, func() bool { return len(rec.since("system", start)) == 3 }, "every sampled stream within its interval")
}

func TestEngine_sampleSpread_appliesToAReloadThatRestartsManyDevices(t *testing.T) {
	const devices, spread = 4, 800 * time.Millisecond
	srv := gnmitest.New(t)
	rec := &subscribeTimes{at: map[string][]time.Time{}}
	srv.OnSubscribe = rec.handler
	e := spreadEngine(t, spreadConfig(t, srv.Address(), devices, "30s"), srv, WithSampleSpread(spread))
	start := time.Now()
	run(t, e)
	waitFor(t, func() bool { return len(rec.since("system", start)) == devices }, "the first start")

	rec.reset()
	start = time.Now()
	if res, err := e.Reload(spreadConfig(t, srv.Address(), devices, "45s")); err != nil || len(res.Changed) != devices {
		t.Fatalf("reload = %+v, %v; want %d devices changed", res, err, devices)
	}
	waitFor(t, func() bool { return len(rec.since("system", start)) == devices }, "the restarted streams")
	wantSpread(t, rec.since("system", start), spread/devices)
}
