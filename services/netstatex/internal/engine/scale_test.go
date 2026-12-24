package engine

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/config"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// TestScale drives the engine at the size it is meant to support. It
// asserts correctness only: CPU and memory are reported, never asserted, so a
// missed target is recorded rather than tuned away. The load generator runs in
// this same process, so the figures are an upper bound on the engine's share.
func TestScale(t *testing.T) {
	if os.Getenv("NETSTATEX_SCALE") != "1" {
		t.Skip("set NETSTATEX_SCALE=1 (and drop -race) to run the scale test")
	}
	const (
		devices = 100
		ifaces  = 100
		window  = 60 * time.Second
	)

	var yaml strings.Builder
	yaml.WriteString("telemetry:\n  stale_after: 5s\n  interface_sample_interval: 1s\ndevices:\n")
	t.Setenv("NSX_TEST_PW", "pw")
	var opts []Option
	for d := 0; d < devices; d++ {
		name := fmt.Sprintf("dev%03d", d)
		srv := gnmitest.New(t)
		srv.OnSubscribe = gnmitest.ScaleStream(ifaces, time.Second)
		// config rejects two devices on one target; the in-memory dialer ignores the port
		fmt.Fprintf(&yaml, "  - name: %s\n    address: %s\n    port: %d\n    platform: arista-eos\n    auth: { username: u, password_env: NSX_TEST_PW }\n",
			name, srv.Address(), 6030+d)
		opts = append(opts, WithDeviceDialOptions(name, srv.DialOptions()))
	}
	cfg, err := config.Parse(strings.NewReader(yaml.String()))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), opts...)
	if err != nil {
		t.Fatal(err)
	}

	// Three memory figures, because they answer different questions: heap is what
	// the model costs, RSS is the footprint an operator sizes a container for, and
	// Sys is address space the runtime reserved and may never touch.
	stopMem := make(chan struct{})
	var peakHeap, peakSys uint64
	var memWG sync.WaitGroup
	memWG.Add(1)
	go func() {
		defer memWG.Done()
		var m runtime.MemStats
		for {
			select {
			case <-stopMem:
				return
			case <-time.After(250 * time.Millisecond):
				runtime.ReadMemStats(&m)
				if m.HeapAlloc > peakHeap {
					peakHeap = m.HeapAlloc
				}
				if m.Sys > peakSys {
					peakSys = m.Sys
				}
			}
		}
	}()

	var before, after syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &before)
	start := time.Now()

	ctx, cancel := context.WithTimeout(context.Background(), window)
	defer cancel()
	e.Run(ctx)

	wall := time.Since(start)
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &after)
	close(stopMem)
	memWG.Wait()

	cpu := time.Duration(after.Utime.Nano()-before.Utime.Nano()) + time.Duration(after.Stime.Nano()-before.Stime.Nano())
	st := e.Stats()

	// Correctness: every device streamed, every interface materialized, nothing
	// failed to decode or fell outside the model.
	if st.DecodeErrors != 0 || st.Unmapped != 0 {
		t.Errorf("decode errors %d, unmapped %d; want 0 and 0", st.DecodeErrors, st.Unmapped)
	}
	for d := 0; d < devices; d++ {
		name := fmt.Sprintf("dev%03d", d)
		got, ok := e.Store().Interfaces(name)
		if !ok || len(got) != ifaces {
			t.Fatalf("%s: %d interfaces (ok=%v); want %d", name, len(got), ok, ifaces)
		}
		if got[0].RxBps == nil || got[0].RateState != state.RateOK {
			t.Fatalf("%s/%s: rate_state %q, rx_bps %v; want OK and a value", name, got[0].Name, got[0].RateState, got[0].RxBps)
		}
	}
	maxRSS := uint64(after.Maxrss)
	if runtime.GOOS != "darwin" {
		maxRSS *= 1024 // Linux reports kilobytes, darwin bytes
	}
	t.Logf("scale: %d devices x %d interfaces, %s wall, %d updates, cpu %s (%.2f cores, generator included), peak heap %d MiB, peak rss %d MiB, peak sys %d MiB, goroutines %d",
		devices, ifaces, wall.Round(time.Second), st.Updates, cpu.Round(time.Millisecond),
		cpu.Seconds()/wall.Seconds(), peakHeap/(1<<20), maxRSS/(1<<20), peakSys/(1<<20), runtime.NumGoroutine())
}
