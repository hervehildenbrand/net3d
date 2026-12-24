package engine

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"github.com/openconfig/gnmi/proto/gnmi_ext"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"

	"github.com/hervehildenbrand/netstatex/internal/config"
	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

type sink struct {
	mu     sync.Mutex
	events []state.Event
}

func (s *sink) Publish(e state.Event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, e)
}

func (s *sink) count(k state.EventKind) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, e := range s.events {
		if e.Kind == k {
			n++
		}
	}
	return n
}

// index returns the current event count, a marker for liveAfter to search
// after: take it right before the action whose LIVE transition you wait for.
func (s *sink) index() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.events)
}

func testConfig(t *testing.T, srv *gnmitest.Server, platform string) *config.Config {
	t.Helper()
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
devices:
  - name: fake1
    address: ` + srv.Address() + `
    platform: ` + platform + `
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func waitFor(t *testing.T, cond func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

// liveAfter waits for a DeviceUpdate published after idx (an index from
// sink.index) that reports device's interface domain going LIVE. Polling the
// store's instantaneous state can miss a LIVE window narrower than the
// engine's tick (a fake stream that only sends Sync goes LIVE on sync and
// STALE again on the next tick), so this asserts on the published transition
// instead.
func liveAfter(t *testing.T, sk *sink, idx int, device, what string) {
	t.Helper()
	waitFor(t, func() bool {
		sk.mu.Lock()
		defer sk.mu.Unlock()
		for _, ev := range sk.events[idx:] {
			if ev.Kind == state.DeviceUpdate && ev.Device == device && !ev.Removed &&
				ev.State.Domains[semantic.DomainInterface].TelemetryState == state.Live {
				return true
			}
		}
		return false
	}, what)
}

// step matches the 100 ms interface_sample_interval of the test config.
const step = int64(100 * time.Millisecond)

func first(req *gnmipb.SubscribeRequest) string {
	return req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName()
}

func octets(iface string, in, out uint64, ts int64) []*gnmipb.SubscribeResponse {
	return []*gnmipb.SubscribeResponse{
		gnmitest.Update(ts, gnmitest.Path("interfaces", "interface[name="+iface+"]", "state", "counters", "in-octets"), gnmitest.Uint(in)),
		gnmitest.Update(ts, gnmitest.Path("interfaces", "interface[name="+iface+"]", "state", "counters", "out-octets"), gnmitest.Uint(out)),
	}
}

func neighbor(ts int64) []*gnmipb.SubscribeResponse {
	p := func(leaf string) *gnmipb.Path {
		return gnmitest.Path("lldp", "interfaces", "interface[name=Ethernet49]", "neighbors", "neighbor[id=1]", "state", leaf)
	}
	return []*gnmipb.SubscribeResponse{
		gnmitest.Update(ts, p("chassis-id"), gnmitest.Str("00:11:22:33:44:55")),
		gnmitest.Update(ts, p("chassis-id-type"), gnmitest.Str("MAC_ADDRESS")),
		gnmitest.Update(ts, p("port-id"), gnmitest.Str("Ethernet3")),
		gnmitest.Update(ts, p("port-id-type"), gnmitest.Str("INTERFACE_NAME")),
		gnmitest.Update(ts, p("system-name"), gnmitest.Str("spine02")),
	}
}

func sendAll(send gnmitest.Sender, resps ...[]*gnmipb.SubscribeResponse) {
	for _, rs := range resps {
		for _, r := range rs {
			_ = send(r)
		}
	}
}

func run(t *testing.T, e *Engine) context.CancelFunc {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("engine did not stop")
		}
	})
	return cancel
}

func TestEngine_endToEnd_ratesLLDPAndHealth(t *testing.T) {
	srv := gnmitest.New(t)
	const sec = int64(time.Second)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		switch first(req) {
		case "interfaces":
			// The EOS adapter must ask for counters with SAMPLE and status ON_CHANGE.
			var modes []gnmipb.SubscriptionMode
			for _, s := range req.GetSubscribe().GetSubscription() {
				modes = append(modes, s.GetMode())
			}
			if modes[0] != gnmipb.SubscriptionMode_SAMPLE || modes[1] != gnmipb.SubscriptionMode_ON_CHANGE {
				return status.Errorf(codes.InvalidArgument, "modes %v", modes)
			}
			sendAll(send, octets("Management1", 1000, 500, 10*sec))
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "ethernet", "state", "port-speed"), gnmitest.Str("openconfig-if-ethernet:SPEED_1GB")))
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "state", "oper-status"), gnmitest.Str("UP")))
			_ = send(gnmitest.Sync())
			sendAll(send, octets("Management1", 2000, 1000, 10*sec+step))
		case "lldp":
			sendAll(send, neighbor(10*sec))
			_ = send(gnmitest.Sync())
		default:
			_ = send(gnmitest.Sync())
		}
		<-ctx.Done()
		return nil
	}
	sk := &sink{}
	e, err := New(testConfig(t, srv, "arista-eos"), sk, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	st := e.Store()
	waitFor(t, func() bool { i, ok := st.Interface("fake1", "Management1"); return ok && i.RxBps != nil }, "rates")
	i, _ := st.Interface("fake1", "Management1")
	if *i.RxBps != 80000 || *i.TxBps != 40000 || *i.RxUtilization != 80000.0/1e9*100 || i.OperState != "UP" || i.RateState != state.RateOK || i.TelemetryState != state.Live {
		t.Fatalf("interface = %+v", i)
	}
	waitFor(t, func() bool { n, _ := st.Neighbors("fake1"); return len(n) == 1 }, "neighbor")
	n, _ := st.Neighbors("fake1")
	if n[0].NeighborID != "00:11:22:33:44:55|Ethernet3" || n[0].RemoteSystemName != "spine02" || n[0].TelemetryState != state.Live {
		t.Fatalf("neighbor = %+v", n[0])
	}
	d, _ := st.Device("fake1")
	if d.Domains[semantic.DomainInterface].TelemetryState != state.Live || d.Domains[semantic.DomainLLDP].TelemetryState != state.Live || !d.Domains[semantic.DomainLLDP].Connected {
		t.Fatalf("device = %+v", d)
	}
	if h := st.Health(); h.Live != 1 || h.Total != 1 {
		t.Fatalf("health = %+v", h)
	}
	// Per-leaf notifications: exactly one "appeared" (once chassis+port are known),
	// every later leaf is a "changed"; interfaces get one event per notification.
	var changes []string
	sk.mu.Lock()
	for _, ev := range sk.events {
		if ev.Kind == state.LLDPUpdate {
			changes = append(changes, ev.Change)
		}
	}
	sk.mu.Unlock()
	if len(changes) == 0 || changes[0] != "appeared" || sk.count(state.InterfaceUpdate) < 2 {
		t.Fatalf("lldp changes = %v, iface events = %d", changes, sk.count(state.InterfaceUpdate))
	}
	for _, c := range changes[1:] {
		if c != "changed" {
			t.Fatalf("lldp changes = %v", changes)
		}
	}
	s := e.Stats()
	if s.Updates == 0 || s.DecodeErrors != 0 {
		t.Fatalf("stats = %+v", s)
	}
}

func TestEngine_streamDrop_goesStaleAndRebaselinesOnReconnect(t *testing.T) {
	srv := gnmitest.New(t)
	const sec = int64(time.Second)
	var mu sync.Mutex
	calls := 0
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) != "interfaces" {
			_ = send(gnmitest.Sync())
			<-ctx.Done()
			return nil
		}
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n == 1 {
			sendAll(send, octets("Ethernet1", 1000, 0, 10*sec))
			_ = send(gnmitest.Sync())
			sendAll(send, octets("Ethernet1", 2000, 0, 10*sec+step))
			return status.Error(codes.Unavailable, "drop")
		}
		// After the gap the counter jumped by 1,000,000 bytes; no rate may span it.
		sendAll(send, octets("Ethernet1", 1_002_000, 0, 20*sec))
		_ = send(gnmitest.Sync())
		sendAll(send, octets("Ethernet1", 1_003_000, 0, 20*sec+step))
		<-ctx.Done()
		return nil
	}
	e, err := New(testConfig(t, srv, "openconfig"), &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	st := e.Store()
	waitFor(t, func() bool {
		i, ok := st.Interface("fake1", "Ethernet1")
		return ok && i.RateState == state.RateOK && *i.RxOctets == 1_003_000
	}, "rates after reconnect")
	i, _ := st.Interface("fake1", "Ethernet1")
	if *i.RxBps != 80000 {
		t.Fatalf("rate spans the gap: %v", *i.RxBps)
	}
	if e.Stats().Reconnects < 1 {
		t.Fatalf("stats = %+v", e.Stats())
	}
	if by := e.Stats().ReconnectsByDevice; by["fake1"] < 1 || len(by) != 1 {
		t.Fatalf("reconnects by device = %v, want fake1 counted alone", by)
	}
}

func TestEngine_silenceGoesStaleByTicker(t *testing.T) {
	srv := gnmitest.New(t)
	const sec = int64(time.Second)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) == "interfaces" {
			sendAll(send, octets("Ethernet1", 1, 1, 10*sec))
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	e, err := New(testConfig(t, srv, "openconfig"), &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	st := e.Store()
	waitFor(t, func() bool { i, ok := st.Interface("fake1", "Ethernet1"); return ok && i.TelemetryState == state.Stale }, "stale by ticker")
	d, _ := st.Device("fake1")
	if d.Domains[semantic.DomainLLDP].TelemetryState != state.Live {
		t.Fatal("lldp must stay live in silence")
	}
}

// Junos exports its internal pseudo devices (dsc, esi, fti0-7, ...) as
// interfaces; the adapter names them and the engine drops every observation
// about them before the store, so no API and no table ever lists them.
func TestEngine_junosPseudoInterfaces_neverReachTheStore(t *testing.T) {
	srv := gnmitest.New(t)
	const sec = int64(time.Second)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) == "interfaces" {
			for _, name := range []string{"et-0/0/1", "dsc", "fti0", "lo0"} {
				sendAll(send, octets(name, 1000, 500, 10*sec))
				_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name="+name+"]", "state", "oper-status"), gnmitest.Str("UP")))
			}
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=esi]", "state", "oper-status"), gnmitest.Str("UP")))
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	e, err := New(testConfig(t, srv, "juniper-junos-evo"), &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	waitFor(t, func() bool { _, ok := e.Store().Interface("fake1", "lo0"); return ok }, "lo0 stored")
	ifaces, _ := e.Store().Interfaces("fake1")
	var names []string
	for _, i := range ifaces {
		names = append(names, i.Name)
	}
	if len(names) != 2 {
		t.Fatalf("interfaces = %v, want et-0/0/1 and lo0 only", names)
	}
	for _, name := range []string{"dsc", "fti0", "esi"} {
		if _, ok := e.Store().Interface("fake1", name); ok {
			t.Errorf("%s reached the store", name)
		}
	}
}

// The ACX5448 exports no port counters: a port that only reports status is
// UNSUPPORTED, em0 (served by the routing engine) gets rates, and there is no
// optics domain.
func TestEngine_acxPortWithoutCountersIsUnsupported(t *testing.T) {
	srv := gnmitest.New(t)
	const sec = int64(time.Second)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) == "interfaces" {
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=xe-0/0/1]", "state", "oper-status"), gnmitest.Str("UP")))
			_ = send(gnmitest.Sync())
			// em0 is the heartbeat, every sample (Junos clamps counters to 2 s); the port stays silent.
			for n := int64(1); ; n++ {
				sendAll(send, octets("em0", uint64(1000*n), uint64(500*n), 10*sec+n*2*sec))
				select {
				case <-ctx.Done():
					return nil
				case <-time.After(time.Duration(step)):
				}
			}
		} else {
			_ = send(gnmitest.Sync())
		}
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(t, srv, "juniper-junos-acx")
	cfg.Telemetry.StaleAfter = 5 * time.Second
	e, err := New(cfg, &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	waitFor(t, func() bool { i, ok := e.Store().Interface("fake1", "em0"); return ok && i.RateState == state.RateOK }, "em0 rates")
	if i, _ := e.Store().Interface("fake1", "xe-0/0/1"); i.RateState != state.RateUnsupported {
		t.Fatalf("xe-0/0/1 rate_state = %s, want UNSUPPORTED", i.RateState)
	}
	d, _ := e.Store().Device("fake1")
	if _, has := d.Domains[semantic.DomainOptics]; has {
		t.Fatal("the ACX has no optics stream, so no optics domain")
	}
}

func TestEngine_unknownPlatformRejected(t *testing.T) {
	srv := gnmitest.New(t)
	cfg := testConfig(t, srv, "openconfig")
	cfg.Devices[0].Platform = "cisco-nxos"
	if _, err := New(cfg, &sink{}, slog.Default()); err == nil {
		t.Fatal("want error")
	}
}

func TestEngine_oneBrokenDeviceDoesNotAffectOthers(t *testing.T) {
	srv := gnmitest.New(t)
	const sec = int64(time.Second)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) == "interfaces" {
			sendAll(send, octets("Ethernet1", 1000, 0, 10*sec))
			_ = send(gnmitest.Sync())
			sendAll(send, octets("Ethernet1", 2000, 0, 10*sec+step))
		} else {
			_ = send(gnmitest.Sync())
		}
		<-ctx.Done()
		return nil
	}
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
devices:
  - name: good
    address: ` + srv.Address() + `
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
  - name: broken
    address: 127.0.0.1:1
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	// Only the healthy device gets the in-memory dialer; "broken" really fails to connect.
	e, err := New(cfg, &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithDeviceDialOptions("good", srv.DialOptions()), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	st := e.Store()
	waitFor(t, func() bool { i, ok := st.Interface("good", "Ethernet1"); return ok && i.RxBps != nil }, "healthy device streaming")
	waitFor(t, func() bool { return e.Stats().Reconnects >= 2 }, "broken device retrying")
	if i, _ := st.Interface("good", "Ethernet1"); *i.RxBps != 80000 || i.TelemetryState != state.Live {
		t.Fatalf("healthy device disturbed by the broken one: %+v", i)
	}
	d, ok := st.Device("broken")
	if !ok || d.Domains[semantic.DomainInterface].TelemetryState != state.Unknown || d.Domains[semantic.DomainInterface].Connected {
		t.Fatalf("broken device = %+v", d.Domains)
	}
	if h := st.Health(); h.Total != 2 || h.Live != 1 || h.Unknown != 1 {
		t.Fatalf("health = %+v", h)
	}
}

func TestEngine_reload_addsRemovesRestartsAndRejectsBadEntries(t *testing.T) {
	srvA, srvB := gnmitest.New(t), gnmitest.New(t)
	var endedA atomic.Int32
	srvA.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		endedA.Add(1)
		return nil
	}
	srvB.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	addrB := srvB.Address() + "-b" // config rejects two devices on one target; the in-memory dialer ignores it
	t.Setenv("NSX_TEST_PW", "pw")
	dev := func(name, addr, encoding string) string {
		return fmt.Sprintf("  - name: %s\n    address: %s\n    platform: arista-eos\n    encoding: %s\n    auth: { username: u, password_env: NSX_TEST_PW }\n", name, addr, encoding)
	}
	parse := func(telemetry, devices string) *config.Config {
		t.Helper()
		cfg, err := config.Parse(strings.NewReader("telemetry:\n  interface_sample_interval: 100ms\n" + telemetry + "devices:\n" + devices))
		if err != nil {
			t.Fatal(err)
		}
		return cfg
	}
	sk := &sink{}
	e, err := New(parse("  stale_after: 300ms\n", dev("fake1", srvA.Address(), "json_ietf")), sk, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithDeviceDialOptions("fake1", srvA.DialOptions()), WithDeviceDialOptions("fake2", srvB.DialOptions()), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	idx := sk.index()
	run(t, e)
	st := e.Store()
	liveAfter(t, sk, idx, "fake1", "fake1 live")

	// Add fake2, and note that a changed telemetry section is reported, not applied.
	idx = sk.index()
	res, err := e.Reload(parse("  stale_after: 1s\n", dev("fake1", srvA.Address(), "json_ietf")+dev("fake2", addrB, "json_ietf")))
	if err != nil || fmt.Sprint(res.Added) != "[fake2]" || len(res.Removed)+len(res.Changed) != 0 || fmt.Sprint(res.Ignored) != "[telemetry]" {
		t.Fatalf("add: %+v %v", res, err)
	}
	liveAfter(t, sk, idx, "fake2", "fake2 live")

	// Remove fake1: its streams end, it leaves the store, consumers are told.
	res, err = e.Reload(parse("  stale_after: 300ms\n", dev("fake2", addrB, "json_ietf")))
	if err != nil || fmt.Sprint(res.Removed) != "[fake1]" {
		t.Fatalf("remove: %+v %v", res, err)
	}
	eosAdapter, _ := platform.Lookup("arista-eos")
	wantEnded := int32(len(eosAdapter.Streams(platform.Options{InterfaceInterval: 100 * time.Millisecond, LLDPInterval: 30 * time.Second})))
	waitFor(t, func() bool { return endedA.Load() == wantEnded }, "fake1's streams to end")
	if _, ok := st.Device("fake1"); ok {
		t.Fatal("fake1 still in the store")
	}
	if _, _, ok := e.Session("fake1"); ok {
		t.Fatal("fake1 session still registered")
	}
	removed := false
	sk.mu.Lock()
	for _, ev := range sk.events {
		removed = removed || (ev.Kind == state.DeviceUpdate && ev.Device == "fake1" && ev.Removed)
	}
	sk.mu.Unlock()
	if !removed {
		t.Fatal("no removed-device event")
	}

	// Change fake2's encoding: it resubscribes with fresh state.
	before := srvB.SubscribeCalls()
	idx = sk.index()
	res, err = e.Reload(parse("  stale_after: 300ms\n", dev("fake2", addrB, "json")))
	if err != nil || fmt.Sprint(res.Changed) != "[fake2]" {
		t.Fatalf("change: %+v %v", res, err)
	}
	waitFor(t, func() bool { return srvB.SubscribeCalls() >= before+2 }, "fake2 to resubscribe")
	liveAfter(t, sk, idx, "fake2", "fake2 live again")

	// An entry that cannot be prepared rejects the whole reload and changes
	// nothing, even when an earlier entry (fake2, changed to json_ietf here)
	// was already prepared: the prepare loop must close that spare session
	// without ever touching the running fake2 or the store.
	before2 := srvB.SubscribeCalls()
	sk.mu.Lock()
	eventsBefore := len(sk.events)
	sk.mu.Unlock()
	bad := dev("fake2", addrB, "json_ietf") + "  - name: fake3\n    address: 192.0.2.9\n    platform: arista-eos\n    auth: { username: u, password_env: NSX_TEST_PW }\n    tls: { enabled: true, ca_file: /nonexistent/ca.pem }\n"
	if _, err := e.Reload(parse("  stale_after: 300ms\n", bad)); err == nil || !strings.Contains(err.Error(), "fake3") {
		t.Fatalf("bad entry accepted: %v", err)
	}
	time.Sleep(50 * time.Millisecond) // let a wrongly-restarted fake2 settle before checking
	if calls := srvB.SubscribeCalls(); calls != before2 {
		t.Fatalf("fake2 resubscribed on a rejected reload: %d calls, want %d", calls, before2)
	}
	sk.mu.Lock()
	for _, ev := range sk.events[eventsBefore:] {
		if ev.Kind == state.DeviceUpdate && ev.Device == "fake2" && ev.Removed {
			sk.mu.Unlock()
			t.Fatal("fake2 restarted (removed event published) on a rejected reload")
		}
	}
	sk.mu.Unlock()
	if _, ok := st.Device("fake3"); ok {
		t.Fatal("fake3 registered despite the failure")
	}
	if _, ok := st.Device("fake2"); !ok {
		t.Fatal("fake2 lost on a rejected reload")
	}
}

// After Run's context is cancelled and Run has returned, the engine is
// stopped: a Reload must not dial new connections or touch the store, since
// nothing would ever close what it starts (reachable when SIGHUP and
// SIGTERM race in serve's select).
func TestEngine_reload_afterRunStops_rejectedAndNothingLeaked(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	e, err := New(testConfig(t, srv, "arista-eos"), &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	waitFor(t, func() bool {
		d, ok := e.Store().Device("fake1")
		return ok && d.Domains[semantic.DomainInterface].TelemetryState == state.Live
	}, "fake1 live")
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("engine did not stop")
	}

	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
devices:
  - name: fake1
    address: ` + srv.Address() + `
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
  - name: fake2
    address: ` + srv.Address() + `
    port: 6031
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.Reload(cfg); err == nil {
		t.Fatal("want error reloading a stopped engine")
	}
	if _, ok := e.Store().Device("fake2"); ok {
		t.Fatal("fake2 registered on a stopped engine")
	}
	if _, _, ok := e.Session("fake2"); ok {
		t.Fatal("fake2 session registered on a stopped engine")
	}
}

// A device's domains are its adapter's stream names, so a platform without an
// isis stream never lists an isis domain that could only stay UNKNOWN.
func TestEngine_registersDomainsFromStreams(t *testing.T) {
	srv := gnmitest.New(t)
	e, err := New(testConfig(t, srv, "arista-eos"), &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	r := e.devices["fake1"]
	t.Cleanup(func() { _ = r.session.Close() })
	check := func(what string) {
		t.Helper()
		var want []semantic.Domain
		for _, s := range r.streams {
			want = append(want, semantic.Domain(s.Name))
		}
		slices.Sort(want)
		d, _ := e.Store().Device("fake1")
		if got := slices.Sorted(maps.Keys(d.Domains)); !slices.Equal(got, want) {
			t.Fatalf("%s: domains = %v, want the stream names %v", what, got, want)
		}
	}
	check("arista-eos")
	// The streams alone decide: a runner with one stream registers one domain.
	r.streams = r.streams[:1]
	e.register(r)
	check("one stream")
}

// A device opted into isis_lsdb gets platform.Options.LSDB, so its adapter
// adds the lsdb stream and the device lists the lsdb domain.
func TestEngine_passesLSDBOption_andRegistersDomain(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
devices:
  - name: fake1
    address: ` + srv.Address() + `
    platform: juniper-junos
    isis_lsdb: true
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	r := e.devices["fake1"]
	t.Cleanup(func() { _ = r.session.Close() })
	d, ok := e.Store().Device("fake1")
	if _, has := d.Domains[semantic.DomainLSDB]; !ok || !has {
		t.Fatalf("domains = %v, want lsdb", d.Domains)
	}
}

func TestEngine_passesBGPOption_andRegistersDomain(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
devices:
  - name: fake1
    address: ` + srv.Address() + `
    platform: juniper-junos
    bgp: true
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	r := e.devices["fake1"]
	t.Cleanup(func() { _ = r.session.Close() })
	d, ok := e.Store().Device("fake1")
	if _, has := d.Domains[semantic.DomainBGP]; !ok || !has {
		t.Fatalf("domains = %v, want bgp", d.Domains)
	}
}

// The handler must recycle the observation buffer between notifications. The
// device is unknown to the store, so the store allocates nothing and the count
// is the handler's own.
func TestOnResponse_counterNotification_reusesObservationBuffer(t *testing.T) {
	n := &gnmipb.Notification{Timestamp: 7, Prefix: gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters")}
	for i, leaf := range []string{"in-octets", "out-octets", "in-pkts", "out-pkts", "in-errors", "out-errors", "in-discards", "out-discards"} {
		n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(leaf), Val: gnmitest.Uint(uint64(100 + i))})
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
	h := &handler{e: &Engine{store: state.New(state.Options{}, nil)}, pseudo: func(string) bool { return false },
		heard: new(atomic.Int64), reconnects: new(atomic.Uint64)}
	recv := time.Unix(100, 0)
	h.OnResponse("ghost", string(semantic.DomainInterface), resp, recv) // warm the buffer
	if allocs := testing.AllocsPerRun(200, func() { h.OnResponse("ghost", string(semantic.DomainInterface), resp, recv) }); allocs != 0 {
		t.Fatalf("%v allocations per notification; want 0", allocs)
	}
	if got := h.e.updates.Load(); got != 202 {
		t.Fatalf("updates = %d; want every notification counted (202)", got)
	}
}

func TestEngine_unmodelledCounterLeaves_arePrefilteredAndStillCounted(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) == "interfaces" {
			n := &gnmipb.Notification{Timestamp: step, Prefix: gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters")}
			for i, leaf := range []string{"in-octets", "out-octets", "in-unknown-protos", "last-read-time", "in-unknown-proto-pkts"} {
				n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(leaf), Val: gnmitest.Uint(uint64(100 + i))})
			}
			_ = send(&gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}})
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	e, err := New(testConfig(t, srv, "arista-eos"), &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	waitFor(t, func() bool {
		i, ok := e.Store().Interface("fake1", "Ethernet7")
		return ok && i.RxOctets != nil && i.TxOctets != nil
	}, "both modelled counters")
	if st := e.Stats(); st.Prefiltered != 3 || st.Unmapped != 3 || st.DecodeErrors != 0 {
		t.Fatalf("prefiltered %d, unmapped %d, decode errors %d; want 3, 3, 0", st.Prefiltered, st.Unmapped, st.DecodeErrors)
	}
}

func TestObsPool_dropsOversizedSlice(t *testing.T) {
	n := &gnmipb.Notification{Timestamp: 7}
	for i := range maxPooledObsCap + 50 {
		n.Update = append(n.Update, &gnmipb.Update{
			Path: gnmitest.Path("interfaces", fmt.Sprintf("interface[name=Ethernet%d]", i), "state", "counters", "in-octets"),
			Val:  gnmitest.Uint(uint64(100 + i)),
		})
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
	h := &handler{
		e:          &Engine{store: state.New(state.Options{}, nil)},
		pseudo:     func(string) bool { return false },
		heard:      new(atomic.Int64),
		reconnects: new(atomic.Uint64),
	}
	recv := time.Unix(100, 0)

	var seenOversized int
	for range 20 {
		h.OnResponse("ghost", string(semantic.DomainInterface), resp, recv)
		got := obsPool.Get().(*[]semantic.Observation)
		if cap(*got) > maxPooledObsCap {
			seenOversized++
		}
		// Return only a fresh small slice so pool stays clean across iterations.
		fresh := make([]semantic.Observation, 0, 16)
		obsPool.Put(&fresh)
	}
	if seenOversized > 0 {
		t.Fatalf("oversized observation slice (cap > %d) returned to obsPool %d/20 times", maxPooledObsCap, seenOversized)
	}

	// Normal-sized notification (<= maxPooledObsCap) must still return its slice to obsPool
	// with all elements cleared (no stale protobuf or *Scope references retained).
	small := &gnmipb.Notification{Timestamp: 7}
	for i := range 32 {
		small.Update = append(small.Update, &gnmipb.Update{
			Path: gnmitest.Path("interfaces", fmt.Sprintf("interface[name=Ethernet%d]", i), "state", "counters", "in-octets"),
			Val:  gnmitest.Uint(uint64(100 + i)),
		})
	}
	smallResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: small}}
	var seenRecycled int
	for range 20 {
		h.OnResponse("ghost", string(semantic.DomainInterface), smallResp, recv)
		got := obsPool.Get().(*[]semantic.Observation)
		if cap(*got) >= 32 && cap(*got) <= maxPooledObsCap {
			seenRecycled++
			for i, o := range (*got)[:cap(*got)] {
				if o.Device != "" || o.Interface != "" || o.Extra != nil {
					t.Fatalf("recycled slice slot %d retained stale reference: %+v", i, o)
				}
			}
		}
		obsPool.Put(got)
	}
	if seenRecycled == 0 {
		t.Fatal("normal-sized observation slice was never returned to obsPool")
	}
}

func TestEngine_Reload_domainToggleRestartsDeviceAndUpdatesStreams(t *testing.T) {
	srv1, srv2 := gnmitest.New(t), gnmitest.New(t)
	for _, srv := range []*gnmitest.Server{srv1, srv2} {
		srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
			_ = send(gnmitest.Sync())
			<-ctx.Done()
			return nil
		}
	}
	t.Setenv("NSX_TEST_PW", "pw")
	addr1, addr2 := srv1.Address(), srv2.Address()+"-acx"

	parse := func(y string) *config.Config {
		t.Helper()
		cfg, err := config.Parse(strings.NewReader(y))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		return cfg
	}

	hasStream := func(e *Engine, dev, name string) bool {
		streams, ok := e.DeviceStreams(dev)
		if !ok {
			return false
		}
		for _, s := range streams {
			if s.Name == name {
				return true
			}
		}
		return false
	}

	baseYAML := func(globalDomains, r1Domains string) string {
		return fmt.Sprintf(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
%sdevices:
  - name: r1
    address: %s
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
%s  - name: acx1
    address: %s
    platform: juniper-junos-acx
    auth: { username: u, password_env: NSX_TEST_PW }
`, globalDomains, addr1, r1Domains, addr2)
	}

	sk := &sink{}
	e, err := New(parse(baseYAML("", "")), sk, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithDeviceDialOptions("r1", srv1.DialOptions()),
		WithDeviceDialOptions("acx1", srv2.DialOptions()),
		WithTickInterval(20*time.Millisecond),
		WithStartupStagger(0, 0),
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := e.DeviceStreams("missing"); ok {
		t.Fatal("DeviceStreams(missing) should return false")
	}
	if !hasStream(e, "r1", "optics") {
		t.Fatal("r1 should initially have optics stream")
	}
	idx := sk.index()
	run(t, e)
	liveAfter(t, sk, idx, "r1", "r1 initial live")
	liveAfter(t, sk, idx, "acx1", "acx1 initial live")

	// 1. Per-device toggle: disable optics on r1.
	idx = sk.index()
	res, err := e.Reload(parse(baseYAML("", "    domains:\n      optics:\n        enabled: false\n")))
	if err != nil {
		t.Fatalf("per-device reload: %v", err)
	}
	if !slices.Equal(res.Changed, []string{"r1"}) || len(res.Added) != 0 || len(res.Removed) != 0 || len(res.Ignored) != 0 {
		t.Fatalf("per-device reload result = %+v, want Changed=[r1] only", res)
	}
	liveAfter(t, sk, idx, "r1", "r1 live after per-device reload")
	d, ok := e.Store().Device("r1")
	if !ok {
		t.Fatal("r1 missing from store")
	}
	if _, has := d.Domains[semantic.DomainOptics]; has {
		t.Fatalf("r1 store domains still contains optics: %v", d.Domains)
	}
	if hasStream(e, "r1", "optics") {
		t.Fatal("r1 DeviceStreams still contains optics after disable")
	}

	// 2. Restore default on r1, then toggle globally via telemetry.domains.
	idx = sk.index()
	res, err = e.Reload(parse(baseYAML("", "")))
	if err != nil || !slices.Equal(res.Changed, []string{"r1"}) {
		t.Fatalf("restore r1 reload: res=%+v err=%v", res, err)
	}
	liveAfter(t, sk, idx, "r1", "r1 live after restore")
	if !hasStream(e, "r1", "optics") {
		t.Fatal("r1 should have optics stream restored")
	}

	// Global telemetry.domains.optics.enabled: false should restart r1 (supports optics),
	// leave acx1 untouched (does not support optics), and not report telemetry as ignored.
	acxBefore := srv2.SubscribeCalls()
	idx = sk.index()
	globalOff := "  domains:\n    optics:\n      enabled: false\n"
	res, err = e.Reload(parse(baseYAML(globalOff, "")))
	if err != nil {
		t.Fatalf("global reload: %v", err)
	}
	if !slices.Equal(res.Changed, []string{"r1"}) || len(res.Added) != 0 || len(res.Removed) != 0 || len(res.Ignored) != 0 {
		t.Fatalf("global reload result = %+v, want Changed=[r1] and no Ignored", res)
	}
	liveAfter(t, sk, idx, "r1", "r1 live after global reload")
	d, _ = e.Store().Device("r1")
	if _, has := d.Domains[semantic.DomainOptics]; has {
		t.Fatalf("r1 store domains still contains optics after global disable: %v", d.Domains)
	}
	if hasStream(e, "r1", "optics") {
		t.Fatal("r1 DeviceStreams still contains optics after global disable")
	}
	if got := srv2.SubscribeCalls(); got != acxBefore {
		t.Fatalf("acx1 resubscribed on unsupported global optics toggle: %d vs %d", got, acxBefore)
	}

	// Re-applying identical global domains config is a no-op.
	res, err = e.Reload(parse(baseYAML(globalOff, "")))
	if err != nil || len(res.Changed)+len(res.Added)+len(res.Removed)+len(res.Ignored) != 0 {
		t.Fatalf("idempotent global reload = %+v, err = %v", res, err)
	}

	// Clearing global disable restarts r1 and brings optics back.
	idx = sk.index()
	res, err = e.Reload(parse(baseYAML("", "")))
	if err != nil || !slices.Equal(res.Changed, []string{"r1"}) || len(res.Ignored) != 0 {
		t.Fatalf("global re-enable reload = %+v, err = %v", res, err)
	}
	liveAfter(t, sk, idx, "r1", "r1 live after global re-enable")
	d, _ = e.Store().Device("r1")
	if _, has := d.Domains[semantic.DomainOptics]; !has {
		t.Fatalf("r1 store domains missing optics after global re-enable: %v", d.Domains)
	}
	if !hasStream(e, "r1", "optics") {
		t.Fatal("r1 DeviceStreams missing optics after global re-enable")
	}

	// Adding empty domain blocks under telemetry.domains must be a complete no-op
	// (no needless device restarts on SIGHUP).
	r1Before, acxBefore := srv1.SubscribeCalls(), srv2.SubscribeCalls()
	res, err = e.Reload(parse(baseYAML("  domains:\n    optics: {}\n    interface: {}\n", "")))
	if err != nil || len(res.Changed)+len(res.Added)+len(res.Removed)+len(res.Ignored) != 0 {
		t.Fatalf("empty global domains reload = %+v, err = %v; want complete no-op", res, err)
	}
	if srv1.SubscribeCalls() != r1Before || srv2.SubscribeCalls() != acxBefore {
		t.Fatalf("empty global domains triggered resubscribe: r1=%d->%d acx1=%d->%d",
			r1Before, srv1.SubscribeCalls(), acxBefore, srv2.SubscribeCalls())
	}

	// Adding an empty per-device domain block must also be a complete no-op.
	res, err = e.Reload(parse(baseYAML("", "    domains:\n      optics: {}\n")))
	if err != nil || len(res.Changed)+len(res.Added)+len(res.Removed)+len(res.Ignored) != 0 {
		t.Fatalf("empty per-device domains reload = %+v, err = %v; want complete no-op", res, err)
	}
	if srv1.SubscribeCalls() != r1Before || srv2.SubscribeCalls() != acxBefore {
		t.Fatalf("empty per-device domains triggered resubscribe: r1=%d->%d acx1=%d->%d",
			r1Before, srv1.SubscribeCalls(), acxBefore, srv2.SubscribeCalls())
	}
}

func TestEngine_redialSilent_guardsAndZeroAllocsOnHealthyTick(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
devices:
  - name: r1
    address: ` + srv.Address() + `
    port: 6030
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
  - name: r2
    address: ` + srv.Address() + `
    port: 6031
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
    domains:
      interface: { enabled: false }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	r1, r2 := e.devices["r1"], e.devices["r2"]

	// 1. Neither connected yet (heard == 0) + r2 has interface disabled: 0 allocs, no redial.
	if allocs := testing.AllocsPerRun(200, func() { e.redialSilent(now) }); allocs != 0 {
		t.Fatalf("redialSilent (heard==0) allocated %.2f allocs/op, want 0", allocs)
	}
	if r1.heard.Load() != 0 || r2.heard.Load() != 0 {
		t.Fatalf("unexpected redial when heard==0: r1=%d r2=%d", r1.heard.Load(), r2.heard.Load())
	}

	// 2. Healthy connected interface stream (now - heard <= limit): 0 allocs, no redial.
	recent := now.Add(-100 * time.Millisecond)
	r1.heard.Store(recent.UnixNano())
	e.store.SetStream("r1", semantic.DomainInterface, gnmi.StreamConnected, nil, recent)
	if allocs := testing.AllocsPerRun(200, func() { e.redialSilent(now) }); allocs != 0 {
		t.Fatalf("redialSilent (healthy tick) allocated %.2f allocs/op, want 0", allocs)
	}
	if got := r1.heard.Load(); got != recent.UnixNano() {
		t.Fatalf("healthy tick triggered redial: heard=%d want=%d", got, recent.UnixNano())
	}

	// 3. Disconnected stream past silence limit: checks DomainConnected == false, 0 allocs, no redial.
	stale := now.Add(-5 * cfg.Telemetry.StaleAfter)
	r1.heard.Store(stale.UnixNano())
	e.store.SetStream("r1", semantic.DomainInterface, gnmi.StreamDisconnected, nil, stale)
	if allocs := testing.AllocsPerRun(200, func() { e.redialSilent(now) }); allocs != 0 {
		t.Fatalf("redialSilent (disconnected silent) allocated %.2f allocs/op, want 0", allocs)
	}
	if got := r1.heard.Load(); got != stale.UnixNano() {
		t.Fatalf("disconnected stream triggered redial: heard=%d want=%d", got, stale.UnixNano())
	}

	// 4. Connected stream silent past redialAfter * stale_after: redials once and resets heard.
	e.store.SetStream("r1", semantic.DomainInterface, gnmi.StreamConnected, nil, stale)
	r1.heard.Store(stale.UnixNano())
	e.redialSilent(now)
	if got := r1.heard.Load(); got != now.UnixNano() {
		t.Fatalf("silent connected stream did not redial: heard=%d want=%d", got, now.UnixNano())
	}
	if r2.heard.Load() != 0 {
		t.Fatalf("interface-disabled device r2 unexpectedly touched: heard=%d", r2.heard.Load())
	}
}

type redialLogCounter struct {
	count *atomic.Int64
}

func (h redialLogCounter) Enabled(context.Context, slog.Level) bool { return true }
func (h redialLogCounter) Handle(_ context.Context, r slog.Record) error {
	r.Attrs(func(a slog.Attr) bool {
		if a.Key == "event" && a.Value.String() == "gnmi_redial" {
			h.count.Add(1)
			return false
		}
		return true
	})
	return nil
}
func (h redialLogCounter) WithAttrs([]slog.Attr) slog.Handler { return h }
func (h redialLogCounter) WithGroup(string) slog.Handler      { return h }

func TestEngine_redialSilent_noSpuriousRedialOnConcurrentReconnect(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 5s
  interface_sample_interval: 100ms
devices:
  - name: r1
    address: ` + srv.Address() + `
    port: 6030
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	var redials atomic.Int64
	e, err := New(cfg, nil, slog.New(redialLogCounter{count: &redials}), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	r1 := e.devices["r1"]
	_ = r1.session.Close() // keep Redial a no-op if the race fires; log counter observes every attempt

	h := &handler{e: e, dev: "r1", pseudo: r1.adapter.PseudoInterface, heard: &r1.heard, reconnects: &r1.reconnects}
	// Seed a fresh initial timestamp before starting concurrent ticks.
	h.OnState("r1", string(semantic.DomainInterface), gnmi.StreamConnected, nil)

	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
				e.redialSilent(time.Now())
			}
		}
	}()

	staleBase := time.Now().Add(-10 * cfg.Telemetry.StaleAfter).UnixNano()
	for i := range 20000 {
		// Disconnect first (connected=false), then age heard as after a long outage
		// (each outage has its own pre-disconnect timestamp, avoiding artificial ABA),
		// then reconnect via OnState (which stores fresh heard before SetStream(Connected)).
		// At no point is the stream simultaneously connected and silent past limit.
		e.store.SetStream("r1", semantic.DomainInterface, gnmi.StreamDisconnected, nil, time.Now())
		r1.heard.Store(staleBase + int64(i))
		h.OnState("r1", string(semantic.DomainInterface), gnmi.StreamConnected, nil)
	}
	close(stop)
	wg.Wait()

	if got := redials.Load(); got != 0 {
		t.Fatalf("spurious redials during concurrent reconnect = %d, want 0", got)
	}
}

func TestOnRawResponse_reusesAndBoundsObsPoolAndUpdatesHeard(t *testing.T) {
	n := &gnmipb.Notification{Timestamp: 7, Prefix: gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters")}
	for i, leaf := range []string{"in-octets", "out-octets", "in-pkts", "out-pkts", "in-errors", "out-errors", "in-discards", "out-discards", "in-unknown-protos"} {
		n.Update = append(n.Update, &gnmipb.Update{Path: gnmitest.Path(leaf), Val: gnmitest.Uint(uint64(100 + i))})
	}
	raw, err := proto.Marshal(&gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}})
	if err != nil {
		t.Fatal(err)
	}
	e := &Engine{store: state.New(state.Options{}, nil)}
	h := &handler{e: e, dev: "ghost", pseudo: func(name string) bool { return name == "dsc" },
		heard: new(atomic.Int64), reconnects: new(atomic.Uint64)}
	recv := time.Unix(100, 0)

	// Non-interface stream must not be handled by OnRawResponse.
	if h.OnRawResponse("ghost", string(semantic.DomainLLDP), raw, recv) {
		t.Fatal("OnRawResponse handled non-interface stream; want false")
	}
	if h.heard.Load() != 0 || e.updates.Load() != 0 {
		t.Fatalf("non-interface rejection mutated state: heard=%d updates=%d", h.heard.Load(), e.updates.Load())
	}

	// Interface counter notification must be handled, update heard & stats, and allocate at most the interface string (1 alloc).
	if !h.OnRawResponse("ghost", string(semantic.DomainInterface), raw, recv) {
		t.Fatal("OnRawResponse did not handle pure counter notification")
	}
	if h.heard.Load() != recv.UnixNano() {
		t.Fatalf("heard = %d; want %d", h.heard.Load(), recv.UnixNano())
	}
	if st := e.Stats(); st.Updates != 1 || st.Prefiltered != 1 || st.Unmapped != 1 || st.DecodeErrors != 0 {
		t.Fatalf("stats = %+v; want Updates=1 Prefiltered=1 Unmapped=1 DecodeErrors=0", st)
	}
	if allocs := testing.AllocsPerRun(200, func() {
		if !h.OnRawResponse("ghost", string(semantic.DomainInterface), raw, recv) {
			t.Fatal("expected fast path")
		}
	}); allocs > 1 {
		t.Fatalf("OnRawResponse allocated %v allocs/op; want <= 1", allocs)
	}

	// Oversized counter notification (> maxPooledObsCap) must NOT return its slice to obsPool.
	big := &gnmipb.Notification{Timestamp: 7}
	for i := range maxPooledObsCap + 50 {
		big.Update = append(big.Update, &gnmipb.Update{
			Path: gnmitest.Path("interfaces", fmt.Sprintf("interface[name=Ethernet%d]", i), "state", "counters", "in-octets"),
			Val:  gnmitest.Uint(uint64(100 + i)),
		})
	}
	bigRaw, err := proto.Marshal(&gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: big}})
	if err != nil {
		t.Fatal(err)
	}
	var seenOversized int
	for range 20 {
		if !h.OnRawResponse("ghost", string(semantic.DomainInterface), bigRaw, recv) {
			t.Fatal("expected fast path on oversized counter notification")
		}
		got := obsPool.Get().(*[]semantic.Observation)
		if cap(*got) > maxPooledObsCap {
			seenOversized++
		}
		fresh := make([]semantic.Observation, 0, 16)
		obsPool.Put(&fresh)
	}
	if seenOversized > 0 {
		t.Fatalf("oversized observation slice (cap > %d) returned to obsPool %d/20 times via OnRawResponse", maxPooledObsCap, seenOversized)
	}
}

func TestEngine_fastPathAndFallback_statsPseudoAndSkipPrefilter(t *testing.T) {
	srv := gnmitest.New(t)
	const sec = int64(time.Second)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		switch first(req) {
		case "interfaces":
			// 1. Pure counter notification with Junos RegisteredExt (fast path) carrying modelled + unmodelled leaves on et-0/0/1.
			n1 := &gnmipb.Notification{Timestamp: 10 * sec, Prefix: gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters")}
			n1.Update = []*gnmipb.Update{
				{Path: gnmitest.Path("in-octets"), Val: gnmitest.Uint(1000)},
				{Path: gnmitest.Path("out-octets"), Val: gnmitest.Uint(500)},
				{Path: gnmitest.Path("in-unknown-protos"), Val: gnmitest.Uint(10)},
				{Path: gnmitest.Path("last-read-time"), Val: gnmitest.Uint(20)},
			}
			_ = send(&gnmipb.SubscribeResponse{
				Response: &gnmipb.SubscribeResponse_Update{Update: n1},
				Extension: []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_RegisteredExt{
					RegisteredExt: &gnmi_ext.RegisteredExtension{Id: 1, Msg: []byte("sensor")}}}},
			})
			// 2. Pure counter notification for Junos pseudo-interface (fast path must still filter pseudo-interfaces).
			sendAll(send, octets("dsc", 999, 999, 10*sec))
			// 3. Non-registered extension counter notification (must fall back transparently to prefilter + proto.Unmarshal + NormalizeInto).
			// Timestamps are 2 s apart to match Junos EVO's clamped 2 s counter interval.
			n2 := &gnmipb.Notification{Timestamp: 10*sec + 2*sec, Prefix: gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters")}
			n2.Update = []*gnmipb.Update{
				{Path: gnmitest.Path("in-octets"), Val: gnmitest.Uint(2000)},
				{Path: gnmitest.Path("out-octets"), Val: gnmitest.Uint(1000)},
				{Path: gnmitest.Path("in-unknown-proto-pkts"), Val: gnmitest.Uint(30)},
			}
			_ = send(&gnmipb.SubscribeResponse{
				Response: &gnmipb.SubscribeResponse_Update{Update: n2},
				Extension: []*gnmi_ext.Extension{{Ext: &gnmi_ext.Extension_Depth{
					Depth: &gnmi_ext.Depth{Level: 1}}}},
			})
			// 4. Non-counter notification on interface stream (oper-status -> fallback).
			_ = send(gnmitest.Update(10*sec+2*sec, gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "oper-status"), gnmitest.Str("UP")))
			_ = send(gnmitest.Sync())
		case "lldp":
			sendAll(send, neighbor(10*sec))
			_ = send(gnmitest.Sync())
		default:
			_ = send(gnmitest.Sync())
		}
		<-ctx.Done()
		return nil
	}

	cfg := testConfig(t, srv, "juniper-junos-evo")
	cfg.Telemetry.StaleAfter = 5 * time.Second
	e, err := New(cfg, &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	// Verify only prefiltered domains clear SkipPrefilter while other domains keep it set.
	streams, ok := e.DeviceStreams("fake1")
	if !ok {
		t.Fatal("DeviceStreams missing fake1")
	}
	for _, st := range streams {
		wantSkip := !semantic.HasPrefilter(semantic.Domain(st.Name))
		if st.SkipPrefilter != wantSkip {
			t.Fatalf("stream %q SkipPrefilter = %v; want %v", st.Name, st.SkipPrefilter, wantSkip)
		}
		if (st.Prefilter != nil) == wantSkip {
			t.Fatalf("stream %q Prefilter set = %v; want %v", st.Name, st.Prefilter != nil, !wantSkip)
		}
	}

	run(t, e)
	waitFor(t, func() bool {
		i, ok := e.Store().Interface("fake1", "et-0/0/1")
		return ok && i.RxBps != nil && i.OperState == "UP"
	}, "et-0/0/1 rates + oper-status")
	waitFor(t, func() bool { n, _ := e.Store().Neighbors("fake1"); return len(n) == 1 }, "lldp neighbor")

	i, _ := e.Store().Interface("fake1", "et-0/0/1")
	if *i.RxBps != 4000 || *i.TxBps != 2000 {
		t.Fatalf("rates = rx:%v tx:%v; want 4000, 2000", *i.RxBps, *i.TxBps)
	}
	if _, hasPseudo := e.Store().Interface("fake1", "dsc"); hasPseudo {
		t.Fatal("pseudo-interface dsc reached the store via fast path")
	}
	if st := e.Stats(); st.Prefiltered != 3 || st.Unmapped != 3 || st.DecodeErrors != 0 {
		t.Fatalf("stats = %+v; want Prefiltered=3 (2 fast + 1 fallback), Unmapped=3, DecodeErrors=0", st)
	}
}

// The adapter marks its vxlan stream SkipPrefilter; the engine clears it because the domain has a filter.
func TestEngine_fastPathAndFallback_vxlanStreamIsPrefiltered(t *testing.T) {
	cfg := testConfig(t, gnmitest.New(t), "arista-eos")
	on := true
	cfg.Devices[0].Domains = map[string]config.DomainConfig{"vxlan": {Enabled: &on}}
	e, err := New(cfg, &sink{}, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	streams, _ := e.DeviceStreams("fake1")
	i := slices.IndexFunc(streams, func(s gnmi.Stream) bool { return s.Name == string(semantic.DomainVXLAN) })
	if i < 0 {
		t.Fatal("no vxlan stream")
	}
	if streams[i].SkipPrefilter || streams[i].Prefilter == nil {
		t.Fatalf("vxlan stream: SkipPrefilter = %v, Prefilter set = %v; want false, true", streams[i].SkipPrefilter, streams[i].Prefilter != nil)
	}
	msg, err := proto.Marshal(gnmitest.Update(7, gnmitest.Path("Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1", "linkStatus"), gnmitest.Str("linkUp")))
	if err != nil {
		t.Fatal(err)
	}
	if _, use := streams[i].Prefilter(nil, msg); !use {
		t.Error("an unmodelled vxlan leaf was not dropped")
	}
	if got := e.Stats().ByStream["vxlan"].Prefiltered; got != 1 {
		t.Errorf("vxlan prefiltered = %d, want 1", got)
	}
}

func TestEngine_domainSampleIntervalOverrides_governFoldingAndAging(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 10s
  interface_sample_interval: 1s
  lldp_sample_interval: 30s
devices:
  - name: oc1
    address: ` + srv.Address() + `
    platform: openconfig
    auth: { username: u, password_env: NSX_TEST_PW }
    domains:
      interface:
        sample_interval: 4s
      lldp:
        sample_interval: 10s
  - name: junos1
    address: 192.0.2.1
    platform: juniper-junos
    auth: { username: u, password_env: NSX_TEST_PW }
  - name: eos1
    address: 192.0.2.2
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
    domains:
      lldp:
        sample_interval: 60s
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	st := e.Store()
	base := time.Unix(1_700_000_000, 0)

	// 1. oc1: domains.interface.sample_interval=4s -> dt=1.5s (< 4s/2=2s) MUST fold
	//    (RxBps stays nil / INITIALIZING), while dt=2.5s (>= 2s) computes RateOK.
	st.SetStream("oc1", semantic.DomainInterface, gnmi.StreamSynced, nil, base)
	st.Apply([]semantic.Observation{
		{Device: "oc1", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: base, RecvTS: base},
		{Device: "oc1", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 500, DeviceTS: base, RecvTS: base},
	})
	st.Apply([]semantic.Observation{
		{Device: "oc1", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: base.Add(1500 * time.Millisecond), RecvTS: base.Add(1500 * time.Millisecond)},
		{Device: "oc1", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 1000, DeviceTS: base.Add(1500 * time.Millisecond), RecvTS: base.Add(1500 * time.Millisecond)},
	})
	if iface, _ := st.Interface("oc1", "Ethernet1"); iface.RxBps != nil || iface.RateState != state.RateInitializing {
		t.Fatalf("oc1 dt=1.5s with interface sample_interval=4s: RateState=%s RxBps=%v, want INITIALIZING / nil (folded)", iface.RateState, iface.RxBps)
	}
	st.Apply([]semantic.Observation{
		{Device: "oc1", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 3500, DeviceTS: base.Add(2500 * time.Millisecond), RecvTS: base.Add(2500 * time.Millisecond)},
		{Device: "oc1", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 1750, DeviceTS: base.Add(2500 * time.Millisecond), RecvTS: base.Add(2500 * time.Millisecond)},
	})
	if iface, _ := st.Interface("oc1", "Ethernet1"); iface.RateState != state.RateOK || iface.RxBps == nil || *iface.RxBps != 8000 {
		t.Fatalf("oc1 dt=2.5s: RateState=%s RxBps=%v, want OK / 8000", iface.RateState, iface.RxBps)
	}

	// 2. oc1: domains.lldp.sample_interval=10s -> LLDPAging threshold is 10s*5/2 = 25s
	//    (not global 30s*5/2 = 75s). Neighbor ages to REMOVED at +26s.
	st.SetStream("oc1", semantic.DomainLLDP, gnmi.StreamSynced, nil, base)
	st.Apply([]semantic.Observation{
		{Device: "oc1", Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "aa:bb", RecvTS: base},
		{Device: "oc1", Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPPortID, Str: "Ethernet2", RecvTS: base},
	})
	// Refresh LLDP stream heartbeat so domain stays LIVE while neighbor stops reporting.
	st.Apply([]semantic.Observation{
		{Device: "oc1", Domain: semantic.DomainLLDP, Field: semantic.LLDPLocalSystemName, Str: "oc1", RecvTS: base.Add(26 * time.Second)},
	})
	st.Tick(base.Add(26 * time.Second))
	ns, _ := st.Neighbors("oc1")
	if len(ns) != 1 || ns[0].NeighborState != state.Removed {
		t.Fatalf("oc1 neighbor at +26s (lldp sample_interval=10s, threshold 25s) = %+v, want REMOVED", ns)
	}

	// 3. junos1: global interface_sample_interval=1s clamped to 2s by junosMinSample ->
	//    dt=700ms (< 2s/2=1s, though >= 1s/2=500ms) MUST fold; dt=2s produces RateOK.
	st.SetStream("junos1", semantic.DomainInterface, gnmi.StreamSynced, nil, base)
	st.Apply([]semantic.Observation{
		{Device: "junos1", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: base, RecvTS: base},
		{Device: "junos1", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxOctets, Uint: 500, DeviceTS: base, RecvTS: base},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos1", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: base.Add(700 * time.Millisecond), RecvTS: base.Add(700 * time.Millisecond)},
		{Device: "junos1", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxOctets, Uint: 1000, DeviceTS: base.Add(700 * time.Millisecond), RecvTS: base.Add(700 * time.Millisecond)},
	})
	if iface, _ := st.Interface("junos1", "et-0/0/1"); iface.RxBps != nil || iface.RateState != state.RateInitializing {
		t.Fatalf("junos1 dt=700ms with clamped 2s interval: RateState=%s RxBps=%v, want INITIALIZING / nil (folded)", iface.RateState, iface.RxBps)
	}
	st.Apply([]semantic.Observation{
		{Device: "junos1", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxOctets, Uint: 3000, DeviceTS: base.Add(2 * time.Second), RecvTS: base.Add(2 * time.Second)},
		{Device: "junos1", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxOctets, Uint: 1500, DeviceTS: base.Add(2 * time.Second), RecvTS: base.Add(2 * time.Second)},
	})
	if iface, _ := st.Interface("junos1", "et-0/0/1"); iface.RateState != state.RateOK || iface.RxBps == nil || *iface.RxBps != 8000 {
		t.Fatalf("junos1 dt=2s: RateState=%s RxBps=%v, want OK / 8000", iface.RateState, iface.RxBps)
	}

	// 4. eos1: ON_CHANGE LLDP with domains.lldp.sample_interval=60s -> pending TTL is
	//    60s*5/2 = 150s (not global 30s*5/2 = 75s). Incomplete neighbor survives +100s
	//    and materializes when PortID arrives at +101s.
	st.SetStream("eos1", semantic.DomainLLDP, gnmi.StreamSynced, nil, base)
	st.Apply([]semantic.Observation{
		{Device: "eos1", Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "cc:dd", RecvTS: base},
	})
	st.Tick(base.Add(100 * time.Second))
	st.Apply([]semantic.Observation{
		{Device: "eos1", Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPPortID, Str: "Ethernet9", RecvTS: base.Add(101 * time.Second)},
	})
	ns, _ = st.Neighbors("eos1")
	if len(ns) != 1 || ns[0].ChassisID != "cc:dd" || ns[0].PortID != "Ethernet9" {
		t.Fatalf("eos1 pending neighbor at +101s (lldp sample_interval=60s, TTL=150s) = %+v, want materialized neighbor", ns)
	}
}

func TestObsPool_initialCapacityHoldsFullCounterSample(t *testing.T) {
	s := obsPool.New().(*[]semantic.Observation)
	if cap(*s) < 20 {
		t.Fatalf("obsPool initial cap = %d, want >= 20 (18 state/counters + 2 ethernet/state/counters)", cap(*s))
	}
}

func TestEngine_prefiltersNoisyNonInterfaceStreams(t *testing.T) {
	t0 := time.Unix(1_700_000_000, 0).UnixNano()
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		subs := req.GetSubscribe().GetSubscription()
		if len(subs) == 0 {
			_ = send(gnmitest.Sync())
			<-ctx.Done()
			return ctx.Err()
		}
		first := ""
		if e := subs[0].GetPath().GetElem(); len(e) > 0 {
			first = e[0].GetName()
		}
		switch first {
		case "qos":
			pfx := gnmitest.Path("qos", "interfaces", "interface[interface-id=Ethernet1]", "output", "queues", "queue[name=UC0]", "state")
			n := &gnmipb.Notification{Timestamp: t0, Prefix: pfx, Update: []*gnmipb.Update{
				{Path: gnmitest.Path("transmit-pkts"), Val: gnmitest.Uint(100)},
				{Path: gnmitest.Path("queue-type"), Val: gnmitest.Str("UNICAST")},
				{Path: gnmitest.Path("name"), Val: gnmitest.Str("UC0")},
			}}
			_ = send(&gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}})
		case "network-instances":
			if len(subs[0].GetPath().GetElem()) >= 5 && subs[0].GetPath().GetElem()[4].GetName() == "bgp" {
				pfx := gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP]",
					"bgp", "neighbors", "neighbor[neighbor-address=10.0.0.1]", "afi-safis", "afi-safi[afi-safi-name=IPV4_UNICAST]", "state", "prefixes")
				n := &gnmipb.Notification{Timestamp: t0, Prefix: pfx, Update: []*gnmipb.Update{
					{Path: gnmitest.Path("received"), Val: gnmitest.Uint(50)},
					{Path: gnmitest.Path("received-pre-policy"), Val: gnmitest.Uint(55)},
					{Path: gnmitest.Path("best-paths"), Val: gnmitest.Uint(50)},
				}}
				_ = send(&gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}})
			}
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return ctx.Err()
	}

	cfg := testConfig(t, srv, "arista-eos")
	yes := true
	cfg.Telemetry.Domains = map[string]config.DomainConfig{
		"bgp":        {Enabled: &yes},
		"qos":        {Enabled: &yes},
		"forwarding": {Enabled: &yes},
		"pipeline":   {Enabled: &yes},
	}
	e, err := New(cfg, &sink{}, slog.Default(), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	waitFor(t, func() bool {
		q, ok := e.Store().QoS("fake1")
		if !ok || q.QueuesTotal == 0 {
			return false
		}
		ns, ok := e.Store().BGPNeighbors("fake1")
		return ok && len(ns) == 1
	}, "qos and bgp state populated")

	st := e.Stats()
	if st.Prefiltered != 4 || st.Unmapped != 4 || st.DecodeErrors != 0 {
		t.Fatalf("stats = %+v; want Prefiltered=4 (2 qos + 2 bgp), Unmapped=4, DecodeErrors=0", st)
	}
}

// A router that delivers every sample later than the one before never goes
// silent, so stale_after cannot catch it: telemetry.late_after must.
func TestEngine_lateAfter_reachesTheStoreAndNeedsARestart(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) == "interfaces" {
			start := time.Now().UnixNano()
			// 50 ms apart on the wire, 10 ms apart on the router's clock.
			for n := int64(1); ctx.Err() == nil; n++ {
				sendAll(send, octets("Ethernet1", uint64(1000*n), uint64(1000*n), start+n*int64(10*time.Millisecond)))
				time.Sleep(50 * time.Millisecond)
			}
			return nil
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	t.Setenv("NSX_TEST_PW", "pw")
	parse := func(lateAfter string) *config.Config {
		t.Helper()
		cfg, err := config.Parse(strings.NewReader("telemetry:\n  stale_after: 300ms\n  interface_sample_interval: 100ms\n  late_after: " + lateAfter +
			"\ndevices:\n  - name: fake1\n    address: " + srv.Address() + "\n    platform: openconfig\n    auth: { username: u, password_env: NSX_TEST_PW }\n"))
		if err != nil {
			t.Fatal(err)
		}
		return cfg
	}
	e, err := New(parse("200ms"), &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	st := e.Store()
	health := func() state.DomainHealth {
		d, _ := st.Device("fake1")
		return d.Domains[semantic.DomainInterface]
	}
	waitFor(t, func() bool {
		h := health()
		return h.TelemetryState == state.Stale && h.Delay != nil && *h.Delay > 200*time.Millisecond
	}, "interface domain stale with a delay over late_after")
	if h := health(); !h.Connected || time.Since(h.LastReceive) > 250*time.Millisecond {
		t.Fatalf("samples stopped arriving, so this showed silence, not lateness: %+v", h)
	}
	if i, ok := st.Interface("fake1", "Ethernet1"); !ok || i.TelemetryState != state.Stale {
		t.Fatalf("late interface = %+v", i)
	}

	res, err := e.Reload(parse("400ms"))
	if err != nil || fmt.Sprint(res.Ignored) != "[telemetry]" || len(res.Added)+len(res.Removed)+len(res.Changed) != 0 {
		t.Fatalf("reload with another late_after: %+v %v", res, err)
	}
}

func TestEngine_nudge_onlyOnTheDeviceThatAsksForIt(t *testing.T) {
	srv1 := gnmitest.New(t)
	srv2 := gnmitest.New(t)
	hold := func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	srv1.OnSubscribe, srv2.OnSubscribe = hold, hold
	t.Setenv("NSX_TEST_PW", "pw")

	parse := func(r1Nudge string) *config.Config {
		t.Helper()
		var nudgeLine string
		if r1Nudge != "" {
			nudgeLine = "    nudge: " + r1Nudge + "\n"
		}
		cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 500ms
  interface_sample_interval: 100ms
devices:
  - name: r1
    address: ` + srv1.Address() + `
    platform: openconfig
    auth: { username: u, password_env: NSX_TEST_PW }
` + nudgeLine + `  - name: r2
    address: ` + srv2.Address() + `-2
    platform: openconfig
    auth: { username: u, password_env: NSX_TEST_PW }
`))
		if err != nil {
			t.Fatal(err)
		}
		return cfg
	}

	e, err := New(parse("100ms"), &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithDeviceDialOptions("r1", srv1.DialOptions()),
		WithDeviceDialOptions("r2", srv2.DialOptions()),
		WithTickInterval(20*time.Millisecond),
		WithStartupStagger(0, 0),
	)
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)

	waitFor(t, func() bool { return srv1.NudgeCalls() >= 2 && srv2.SubscribeCalls() > 0 }, "nudge calls on r1 and connection on r2")
	if got := srv2.NudgeCalls(); got != 0 {
		t.Fatalf("r2 nudge calls = %d, want 0", got)
	}

	// Removing nudge via Reload restarts only r1 and stops further nudge calls
	// even after r1's reloaded session reconnects.
	subsBefore := srv1.SubscribeCalls()
	res, err := e.Reload(parse(""))
	if err != nil || fmt.Sprint(res.Changed) != "[r1]" {
		t.Fatalf("reload removing nudge: %+v %v", res, err)
	}
	waitFor(t, func() bool { return srv1.SubscribeCalls() > subsBefore }, "r1 reconnected after reload")
	after := srv1.NudgeCalls()
	time.Sleep(250 * time.Millisecond)
	if got := srv1.NudgeCalls(); got != after {
		t.Fatalf("r1 nudge calls continued after reload removed nudge: %d -> %d", after, got)
	}
}

func TestEngine_redialSilent_respectsPerDeviceInterfaceSampleInterval(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 5s
  interface_sample_interval: 1s
devices:
  - name: slow-r1
    address: ` + srv.Address() + `
    port: 6030
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
    domains:
      interface: { sample_interval: 20s }
  - name: junos-r2
    address: ` + srv.Address() + `
    port: 6031
    platform: juniper-junos
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})

	t0 := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	r1, r2 := e.devices["slow-r1"], e.devices["junos-r2"]
	e.store.SetStream("slow-r1", semantic.DomainInterface, gnmi.StreamConnected, nil, t0)
	e.store.SetStream("junos-r2", semantic.DomainInterface, gnmi.StreamConnected, nil, t0)
	r1.heard.Store(t0.UnixNano())
	r2.heard.Store(t0.UnixNano())

	// At t0+25s: exceeds global 3*5s=15s, so junos-r2 (2s clamp -> 5s stale -> 15s redial) MUST redial,
	// while slow-r1 (20s interval -> 40s stale -> 120s redial) MUST NOT redial.
	t25 := t0.Add(25 * time.Second)
	e.redialSilent(t25)
	if got := r1.heard.Load(); got != t0.UnixNano() {
		t.Fatalf("slow-r1 redialed prematurely at 25s (effective limit should be 120s)")
	}
	if got := r2.heard.Load(); got != t25.UnixNano() {
		t.Fatalf("junos-r2 did not redial at 25s (default limit 15s): heard=%d want=%d", got, t25.UnixNano())
	}

	// At t0+125s (> 120s): slow-r1 MUST redial.
	t125 := t0.Add(125 * time.Second)
	e.redialSilent(t125)
	if got := r1.heard.Load(); got != t125.UnixNano() {
		t.Fatalf("slow-r1 did not redial at 125s: heard=%d want=%d", got, t125.UnixNano())
	}
}

func TestEngine_crossDomainDeletes_doNotCorruptOrReviveDisconnectedDomains(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 5s
  interface_sample_interval: 1s
devices:
  - name: r1
    address: ` + srv.Address() + `
    port: 6030
    platform: juniper-junos
    auth: { username: u, password_env: NSX_TEST_PW }
    domains:
      isis: { enabled: true }
      forwarding: { enabled: true }
      hardware: { enabled: true }
      optics: { enabled: true }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})

	r := e.devices["r1"]
	h := &handler{e: e, dev: "r1", pseudo: r.adapter.PseudoInterface, heard: &r.heard, reconnects: &r.reconnects}
	t0 := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)

	// Connect all four domains and seed IS-IS adjacency, forwarding VRF CUST-A, and hardware PSUs.
	for _, dom := range []semantic.Domain{semantic.DomainISIS, semantic.DomainForwarding, semantic.DomainHardware, semantic.DomainOptics} {
		e.store.SetStream("r1", dom, gnmi.StreamConnected, nil, t0)
		e.store.SetStream("r1", dom, gnmi.StreamSynced, nil, t0)
	}
	e.store.Apply([]semantic.Observation{
		{Domain: semantic.DomainISIS, Device: "r1", Interface: "et-0/0/1", NeighborKey: "0000.0000.0002", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "CUST-A", Field: semantic.FwdNIType, Str: "L3VRF", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.PSUOutputPower, Float: 200, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU2", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU2", Field: semantic.PSUOutputPower, Float: 180, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "r1", Interface: "et-0/0/1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t0},
	})

	// 1. Forwarding-stream delete of VRF CUST-A must remove CUST-A from forwardingStore
	// and MUST NOT wipe live IS-IS adjacencies.
	delVRF := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: t0.Add(time.Second).UnixNano(),
		Delete:    []*gnmipb.Path{gnmitest.Path("network-instances", "network-instance[name=CUST-A]")},
	}}}
	h.OnResponse("r1", string(semantic.DomainForwarding), delVRF, t0.Add(time.Second))

	adjs, _ := e.store.Adjacencies("r1")
	if len(adjs) != 1 || adjs[0].State != "UP" {
		t.Fatalf("forwarding VRF delete corrupted live IS-IS adjacencies: %+v", adjs)
	}
	fwd, _ := e.store.Forwarding("r1")
	if len(fwd.Instances) != 0 {
		t.Fatalf("forwarding VRF delete did not remove CUST-A: %+v", fwd.Instances)
	}

	// 2. Disconnect IS-IS; another forwarding-stream VRF delete must NOT revive disconnected IS-IS to LIVE.
	e.store.SetStream("r1", semantic.DomainISIS, gnmi.StreamDisconnected, io.EOF, t0.Add(2*time.Second))
	h.OnResponse("r1", string(semantic.DomainForwarding), delVRF, t0.Add(3*time.Second))
	dev, _ := e.store.Device("r1")
	if got := dev.Domains[semantic.DomainISIS].TelemetryState; got != state.Stale {
		t.Fatalf("disconnected IS-IS revived to %s after forwarding delete", got)
	}

	// 3. Disconnect optics; hardware-stream 2-elem /components/component[name=PSU1] and
	// 3-elem /components/component[name=PSU2]/state deletes must remove PSUs without reviving optics.
	e.store.SetStream("r1", semantic.DomainOptics, gnmi.StreamDisconnected, io.EOF, t0.Add(2*time.Second))
	delHW := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: t0.Add(3 * time.Second).UnixNano(),
		Delete: []*gnmipb.Path{
			gnmitest.Path("components", "component[name=PSU1]"),
			gnmitest.Path("components", "component[name=PSU2]", "state"),
		},
	}}}
	h.OnResponse("r1", string(semantic.DomainHardware), delHW, t0.Add(3*time.Second))

	hw, _ := e.store.Hardware("r1")
	if len(hw.PSUs) != 0 {
		t.Fatalf("hardware component deletes did not remove PSU1/PSU2: %+v", hw.PSUs)
	}
	dev, _ = e.store.Device("r1")
	if got := dev.Domains[semantic.DomainOptics].TelemetryState; got != state.Stale {
		t.Fatalf("disconnected optics revived to %s after hardware component delete", got)
	}
}

func TestEngine_pseudoInterfaceFilter_preservesJunosVRFsInForwarding(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 5s
  interface_sample_interval: 1s
devices:
  - name: mx1
    address: ` + srv.Address() + `
    port: 6030
    platform: juniper-junos
    auth: { username: u, password_env: NSX_TEST_PW }
    domains:
      forwarding: { enabled: true }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})

	r := e.devices["mx1"]
	h := &handler{e: e, dev: "mx1", pseudo: r.adapter.PseudoInterface, heard: &r.heard, reconnects: &r.reconnects}
	t0 := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)

	// Forwarding VRFs named "gre", "tap", "irb" must survive, while interface "gre" must be filtered.
	fwdResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: t0.UnixNano(),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("network-instances", "network-instance[name=gre]", "state", "type"), Val: gnmitest.Str("L3VRF")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=tap]", "state", "type"), Val: gnmitest.Str("L3VRF")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=irb]", "state", "type"), Val: gnmitest.Str("L3VRF")},
		},
	}}}
	h.OnResponse("mx1", string(semantic.DomainForwarding), fwdResp, t0)

	ifResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: t0.UnixNano(),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("interfaces", "interface[name=gre]", "state", "oper-status"), Val: gnmitest.Str("UP")},
			{Path: gnmitest.Path("interfaces", "interface[name=et-0/0/0]", "state", "oper-status"), Val: gnmitest.Str("UP")},
		},
	}}}
	h.OnResponse("mx1", string(semantic.DomainInterface), ifResp, t0)

	fwd, _ := e.store.Forwarding("mx1")
	if len(fwd.Instances) != 3 {
		t.Fatalf("Junos forwarding VRFs gre/tap/irb were filtered: got %+v, want 3 instances", fwd.Instances)
	}
	ifs, _ := e.store.Interfaces("mx1")
	if len(ifs) != 1 || ifs[0].Name != "et-0/0/0" {
		t.Fatalf("interfaces = %+v, want only et-0/0/0 (pseudo gre filtered)", ifs)
	}
}

func TestEngine_New_closesPreparedSessionsOnLaterFailure(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
devices:
  - name: good1
    address: ` + srv.Address() + `
    port: 6030
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
  - name: broken2
    address: ` + srv.Address() + `
    port: 6031
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
    tls:
      enabled: true
      ca_file: /nonexistent/netstatex-missing-ca.pem
`))
	if err != nil {
		t.Fatal(err)
	}

	// Warm up once, then measure goroutine growth across repeated failed New calls.
	_, _ = New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	time.Sleep(50 * time.Millisecond)
	base := runtime.NumGoroutine()

	const attempts = 15
	for range attempts {
		if _, err := New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions())); err == nil {
			t.Fatal("expected New to fail on broken2")
		}
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if runtime.NumGoroutine() < base+attempts/2 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("Engine.New leaked sessions/goroutines on partial failure: baseline=%d after=%d (+%d for %d failed calls)",
		base, runtime.NumGoroutine(), runtime.NumGoroutine()-base, attempts)
}

func TestEngine_Reload_prepareRunsOutsideEngineMutex(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg1, err := config.Parse(strings.NewReader(`
devices:
  - name: d1
    address: ` + srv.Address() + `
    port: 6030
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg1, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})

	// Create a FIFO so tlsConfig -> os.ReadFile blocks inside e.prepare during Reload.
	fifo := filepath.Join(t.TempDir(), "slow-ca.pem")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skipf("mkfifo unavailable: %v", err)
	}
	cfg2, err := config.Parse(strings.NewReader(`
devices:
  - name: d1
    address: ` + srv.Address() + `
    port: 6030
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
  - name: d2
    address: ` + srv.Address() + `
    port: 6031
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
    tls:
      enabled: true
      ca_file: ` + fifo + `
`))
	if err != nil {
		t.Fatal(err)
	}

	reloadDone := make(chan error, 1)
	go func() {
		_, err := e.Reload(cfg2)
		reloadDone <- err
	}()

	// Give Reload a moment to enter os.ReadFile on the FIFO.
	time.Sleep(50 * time.Millisecond)

	// e.Stats() acquires e.mu; if Reload holds e.mu during prepare, Stats() blocks!
	statsDone := make(chan struct{})
	go func() {
		_ = e.Stats()
		close(statsDone)
	}()

	var blocked bool
	select {
	case <-statsDone:
	case <-time.After(300 * time.Millisecond):
		blocked = true
	}

	// Unblock FIFO by opening write end and closing with invalid PEM so Reload fails cleanly.
	w, err := os.OpenFile(fifo, os.O_WRONLY, 0)
	if err == nil {
		_, _ = w.WriteString("not-a-cert")
		_ = w.Close()
	}
	if err := <-reloadDone; err == nil {
		t.Fatal("expected Reload to fail on invalid PEM")
	}
	<-statsDone
	if blocked {
		t.Fatal("Engine.Reload held e.mu while running e.prepare (blocked e.Stats)")
	}
}

func TestEngine_register_plumbsBGPAndNTPIntervalsToStore(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
devices:
  - name: r1
    address: ` + srv.Address() + `
    port: 6030
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }
    domains:
      bgp: { enabled: true, sample_interval: 15s }
      ntp: { enabled: true, sample_interval: 20s }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})

	t0 := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	e.store.SetStream("r1", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)
	e.store.SetStream("r1", semantic.DomainNTP, gnmi.StreamConnected, nil, t0)
	e.store.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: t0},
	})
	e.store.SetStream("r1", semantic.DomainBGP, gnmi.StreamSynced, nil, t0.Add(time.Second))
	e.store.SetStream("r1", semantic.DomainNTP, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// Healthy stream activity at 46s (> 3*15s for BGP, < 3*20s for NTP):
	// vanished BGP neighbor 192.0.2.1 expires while NTP server 10.0.0.1 survives.
	e.store.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.NIInterface, Str: "lo0", RecvTS: t0.Add(46 * time.Second), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Key: "lo0.0"}},
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0.Add(46 * time.Second)},
	})
	e.store.Tick(t0.Add(46 * time.Second))
	if ns, _ := e.store.BGPNeighbors("r1"); len(ns) != 0 {
		t.Fatalf("at 46s: BGP neighbor did not expire using plumbed 15s interval: %+v", ns)
	}
	if ntp, _ := e.store.NTP("r1"); len(ntp.Servers) != 1 {
		t.Fatalf("at 46s: NTP server expired prematurely before 3*20s: %+v", ntp.Servers)
	}
	// Healthy NTP poll at 61s (> 3*20s for NTP): skipped within the 30s NTP tick cadence after 46s,
	// then expires on the next scheduled NTP tick at 76s.
	e.store.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "r1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0.Add(61 * time.Second)},
	})
	e.store.Tick(t0.Add(61 * time.Second))
	if ntp, _ := e.store.NTP("r1"); len(ntp.Servers) != 1 {
		t.Fatalf("at 61s (before next NTP tick): expected 1 server, got %+v", ntp.Servers)
	}
	e.store.Tick(t0.Add(76 * time.Second))
	if ntp, _ := e.store.NTP("r1"); len(ntp.Servers) != 0 {
		t.Fatalf("at 76s: NTP server did not expire using plumbed 20s interval: %+v", ntp.Servers)
	}
}

func TestEngine_DecodeErrors_RateLimitedWarnWithoutSecrets(t *testing.T) {
	srv := gnmitest.New(t)
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	e, err := New(testConfig(t, srv, "arista-eos"), &sink{}, logger, WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})

	t0 := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	now := t0
	e.now = func() time.Time { return now }

	h := &handler{e: e, dev: "fake1", pseudo: func(string) bool { return false }, heard: &atomic.Int64{}, reconnects: &atomic.Uint64{}}
	badResp := gnmitest.Update(1, gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "physical-channels", "channel[index=1]", "state", "input-power", "instant"), gnmitest.Str("not-a-float"))
	okResp := gnmitest.Update(2, gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "physical-channels", "channel[index=1]", "state", "input-power", "instant"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: -4.2}})

	// Zero decode errors emits no log.
	h.OnResponse("fake1", "optics", okResp, now)
	if logBuf.Len() != 0 {
		t.Fatalf("unexpected log on valid response: %s", logBuf.String())
	}

	// First real decode error logs WARN with device, stream, count, and no IP/credentials.
	h.OnResponse("fake1", "optics", badResp, now)
	// Second within 5 minutes for same (device, stream) is suppressed.
	now = t0.Add(4*time.Minute + 59*time.Second)
	h.OnResponse("fake1", "optics", badResp, now)
	// Different stream for the same device logs immediately.
	h.OnResponse("fake1", "hardware", badResp, now)
	// After 5 minutes, (fake1, optics) logs again.
	now = t0.Add(5 * time.Minute)
	h.OnResponse("fake1", "optics", badResp, now)

	lines := strings.Split(strings.TrimSpace(logBuf.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("got %d warn lines, want 3:\n%s", len(lines), logBuf.String())
	}
	if s := e.Stats(); s.DecodeErrors != 4 {
		t.Fatalf("DecodeErrors = %d, want 4", s.DecodeErrors)
	}
	raw := logBuf.String()
	for _, want := range []string{`"level":"WARN"`, `"device":"fake1"`, `"stream":"optics"`, `"stream":"hardware"`, `"count":1`} {
		if !strings.Contains(raw, want) {
			t.Errorf("log missing %s:\n%s", want, raw)
		}
	}
	for _, forbidden := range []string{srv.Address(), "NSX_TEST_PW", "pw", "not-a-float"} {
		if forbidden != "" && strings.Contains(raw, forbidden) {
			t.Errorf("log leaked %q:\n%s", forbidden, raw)
		}
	}
}

func TestEngine_LSDB_WiresSilenceTimeoutAndKeepalive(t *testing.T) {
	srv := gnmitest.New(t)
	t.Setenv("NSX_TEST_PW", "pw")

	parse := func(extra string) *config.Config {
		t.Helper()
		cfg, err := config.Parse(strings.NewReader(extra + `
devices:
  - name: rr1
    address: ` + srv.Address() + `
    platform: juniper-junos
    isis_lsdb: true
    auth: { username: u, password_env: NSX_TEST_PW }
`))
		if err != nil {
			t.Fatal(err)
		}
		return cfg
	}
	newEng := func(cfg *config.Config) *Engine {
		t.Helper()
		e, err := New(cfg, &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			for _, r := range e.devices {
				_ = r.session.Close()
			}
		})
		return e
	}
	streamTimeout := func(t *testing.T, e *Engine, dev, name string) time.Duration {
		t.Helper()
		streams, ok := e.DeviceStreams(dev)
		if !ok {
			t.Fatalf("device %q not found", dev)
		}
		for _, st := range streams {
			if st.Name == name {
				return st.SilenceTimeout
			}
		}
		t.Fatalf("stream %q not found on %q", name, dev)
		return 0
	}

	// Default config: LSDB gets 30m silence timeout, others 0, TCPKeepalive 60s/15s/4 enabled.
	e := newEng(parse(""))
	if got := streamTimeout(t, e, "rr1", "lsdb"); got != 30*time.Minute {
		t.Fatalf("default lsdb SilenceTimeout = %v, want 30m", got)
	}
	if got := streamTimeout(t, e, "rr1", "interface"); got != 0 {
		t.Fatalf("default interface SilenceTimeout = %v, want 0", got)
	}
	sess, _, _ := e.Session("rr1")
	ka := sess.KeepAliveConfig()
	if !ka.Enable || ka.Idle != 60*time.Second || ka.Interval != 15*time.Second || ka.Count != 4 || sess.TCPKeepaliveDisabled() {
		t.Fatalf("default session KeepAliveConfig = %+v disabled=%v, want Enable=true Idle=60s Interval=15s Count=4 disabled=false", ka, sess.TCPKeepaliveDisabled())
	}

	// Overridden config: custom TCPKeepalive and per-domain silence_resubscribe.
	customCfg := parse(`
telemetry:
  tcp_keepalive:
    idle: 45s
    interval: 10s
    count: 5
  domains:
    lsdb:
      silence_resubscribe: 15m
    isis:
      silence_resubscribe: 10m
`)
	e2 := newEng(customCfg)
	if got := streamTimeout(t, e2, "rr1", "lsdb"); got != 15*time.Minute {
		t.Fatalf("custom lsdb SilenceTimeout = %v, want 15m", got)
	}
	if got := streamTimeout(t, e2, "rr1", "isis"); got != 10*time.Minute {
		t.Fatalf("custom isis SilenceTimeout = %v, want 10m", got)
	}
	sess2, _, _ := e2.Session("rr1")
	ka2 := sess2.KeepAliveConfig()
	if !ka2.Enable || ka2.Idle != 45*time.Second || ka2.Interval != 10*time.Second || ka2.Count != 5 {
		t.Fatalf("custom session KeepAliveConfig = %+v, want Enable=true Idle=45s Interval=10s Count=5", ka2)
	}

	// Disabled keepalive and disabled LSDB silence timeout.
	disabledCfg := parse(`
telemetry:
  tcp_keepalive:
    enabled: false
  domains:
    lsdb:
      silence_resubscribe: 0
`)
	e3 := newEng(disabledCfg)
	if got := streamTimeout(t, e3, "rr1", "lsdb"); got != 0 {
		t.Fatalf("disabled lsdb SilenceTimeout = %v, want 0", got)
	}
	sess3, _, _ := e3.Session("rr1")
	if ka3 := sess3.KeepAliveConfig(); ka3.Enable || !sess3.TCPKeepaliveDisabled() {
		t.Fatalf("disabled session KeepAliveConfig.Enable=%v TCPKeepaliveDisabled=%v, want false, true", ka3.Enable, sess3.TCPKeepaliveDisabled())
	}

	// Reload detects changed telemetry.tcp_keepalive as requiring restart.
	res, err := e.Reload(customCfg)
	if err != nil {
		t.Fatalf("Reload: %v", err)
	}
	if !slices.Contains(res.Ignored, "telemetry") {
		t.Fatalf("Reload Ignored = %v, want telemetry when tcp_keepalive changed", res.Ignored)
	}
}

func TestEngine_StartDelays_StaggersOnChangeStreamsWithoutDelayingPrimaryInterface(t *testing.T) {
	t.Setenv("NSX_TEST_PW", "pw")
	var b strings.Builder
	b.WriteString(`
telemetry:
  stale_after: 60s
  interface_sample_interval: 1s
  domains:
    optics: { enabled: false }
    system: { enabled: false }
    hardware: { enabled: false }
    resources: { enabled: false }
    ntp: { enabled: false }
devices:
`)
	const n = 4
	for i := range n {
		fmt.Fprintf(&b, "  - name: r%d\n    address: 192.0.2.%d\n    platform: juniper-junos\n    auth: { username: u, password_env: NSX_TEST_PW }\n", i, 10+i)
	}
	cfg, err := config.Parse(strings.NewReader(b.String()))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}

	adapter, _ := platform.Lookup("juniper-junos")
	opts := cfg.PlatformOptions(cfg.Devices[0])
	streams := adapter.Streams(opts)

	// Verify 4 devices each have interface + 4 ON_CHANGE streams (lldp, isis, bfd, alarms).
	wantStreams := []string{"interface", "lldp", "isis", "bfd", "alarms"}
	gotNames := make([]string, len(streams))
	for j, s := range streams {
		gotNames[j] = s.Name
	}
	if !slices.Equal(gotNames, wantStreams) {
		t.Fatalf("streams = %v, want %v", gotNames, wantStreams)
	}

	const (
		deviceSpread = 4 * time.Second
		streamStep   = 250 * time.Millisecond
		sampleSpread = 30 * time.Second
	)

	// Each device's interface stream starts at deviceOffset = deviceSpread * i / n,
	// and each sibling ON_CHANGE stream is spaced by +streamStep (+250ms, +500ms, +750ms, +1000ms).
	for i := range n {
		delays := computeStreamStartDelays(streams, opts, i, n, sampleSpread, deviceSpread, streamStep)
		if len(delays) != len(streams) {
			t.Fatalf("device %d: got %d delays, want %d", i, len(delays), len(streams))
		}
		deviceOffset := deviceSpread * time.Duration(i) / time.Duration(n)
		if delays[0] != deviceOffset {
			t.Fatalf("device %d interface delay = %v, want %v", i, delays[0], deviceOffset)
		}
		for k := 1; k < len(delays); k++ {
			want := deviceOffset + streamStep*time.Duration(k)
			if delays[k] != want {
				t.Fatalf("device %d stream %q delay = %v, want %v", i, streams[k].Name, delays[k], want)
			}
		}
	}

	// Disabling both knobs (0/0) gives zero delay across all streams and devices.
	for i := range n {
		delays := computeStreamStartDelays(streams, opts, i, n, 0, 0, 0)
		for j, d := range delays {
			if d != 0 {
				t.Fatalf("0/0 device %d stream %q delay = %v, want 0", i, streams[j].Name, d)
			}
		}
	}

	// Sampled stream keeps sampleSpread * i / n, floored at deviceBase + streamStep.
	opticsOpts := platform.Options{InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second}
	withOptics := []gnmi.Stream{
		{Name: string(semantic.DomainInterface), Subscriptions: []*gnmipb.Subscription{{Mode: gnmipb.SubscriptionMode_SAMPLE, SampleInterval: uint64(time.Second)}}},
		{Name: string(semantic.DomainAlarms), Subscriptions: []*gnmipb.Subscription{{Mode: gnmipb.SubscriptionMode_ON_CHANGE}}},
		{Name: string(semantic.DomainOptics), Subscriptions: []*gnmipb.Subscription{{Mode: gnmipb.SubscriptionMode_SAMPLE, SampleInterval: uint64(30 * time.Second)}}},
	}
	// When sampleSpread=1s for device 1/4, raw sample delay is 250ms, floored at 1s + 250ms = 1250ms.
	floored := computeStreamStartDelays(withOptics, opticsOpts, 1, 4, time.Second, deviceSpread, streamStep)
	if floored[0] != time.Second || floored[1] != 1250*time.Millisecond || floored[2] != 1250*time.Millisecond {
		t.Fatalf("floored sampled delays = %v, want [1s 1.25s 1.25s]", floored)
	}
	// When sampleSpread=30s for device 1/4, sampled stream uses 30s/4 = 7.5s (> floor).
	spreaded := computeStreamStartDelays(withOptics, opticsOpts, 1, 4, 30*time.Second, deviceSpread, streamStep)
	if spreaded[2] != 7500*time.Millisecond {
		t.Fatalf("spreaded sampled delay = %v, want 7.5s", spreaded[2])
	}

	// End-to-end verification with Engine + WithStartupStagger using fast deterministic timings.
	srv := gnmitest.New(t)
	rec := &subscribeTimes{at: map[string][]time.Time{}}
	srv.OnSubscribe = rec.handler
	var e2eB strings.Builder
	e2eB.WriteString(`
telemetry:
  stale_after: 60s
  interface_sample_interval: 1s
  startup_stagger:
    device_spread: 10s
    stream_step: 5s
  domains:
    optics: { enabled: false }
    system: { enabled: false }
    hardware: { enabled: false }
    resources: { enabled: false }
    ntp: { enabled: false }
devices:
`)
	for i := range 2 {
		fmt.Fprintf(&e2eB, "  - name: r%d\n    address: '%s-%d'\n    platform: juniper-junos\n    auth: { username: u, password_env: NSX_TEST_PW }\n", i, srv.Address(), i)
	}
	e2eCfg, err := config.Parse(strings.NewReader(e2eB.String()))
	if err != nil {
		t.Fatalf("Parse e2eCfg: %v", err)
	}
	e, err := New(e2eCfg, &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithDialOptions(srv.DialOptions()),
		WithStartupStagger(80*time.Millisecond, 30*time.Millisecond),
	)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	start := time.Now()
	run(t, e)
	waitFor(t, func() bool {
		return len(rec.since("interfaces", start)) == 2 && len(rec.since("lldp", start)) == 2 && len(rec.since("bfd", start)) == 2
	}, "staggered ON_CHANGE streams")
	ifacesAt := rec.since("interfaces", start)
	lldpAt := rec.since("lldp", start)
	if ifacesAt[1] < 40*time.Millisecond {
		t.Fatalf("second interface stream subscribed at %v, want >= 40ms", ifacesAt[1])
	}
	if lldpAt[0] < 30*time.Millisecond {
		t.Fatalf("first lldp ON_CHANGE stream subscribed at %v, want >= 30ms", lldpAt[0])
	}

	// Reload detects changed telemetry.startup_stagger as requiring restart.
	changedCfg, err := config.Parse(strings.NewReader(strings.Replace(e2eB.String(), "device_spread: 10s", "device_spread: 2s", 1)))
	if err != nil {
		t.Fatalf("Parse changedCfg: %v", err)
	}
	res, err := e.Reload(changedCfg)
	if err != nil {
		t.Fatalf("Reload: %v", err)
	}
	if !slices.Contains(res.Ignored, "telemetry") {
		t.Fatalf("Reload Ignored = %v, want telemetry when startup_stagger changed", res.Ignored)
	}
}

func TestEngine_Stats_ByStreamTracksPerDomainCounters(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		switch first(req) {
		case "interfaces":
			n := &gnmipb.Notification{Timestamp: step, Prefix: gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters")}
			n.Update = []*gnmipb.Update{
				{Path: gnmitest.Path("in-octets"), Val: gnmitest.Uint(100)},
				{Path: gnmitest.Path("in-unknown-protos"), Val: gnmitest.Uint(1)},
				{Path: gnmitest.Path("last-read-time"), Val: gnmitest.Uint(2)},
			}
			_ = send(&gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}})
			// Non-counter bad value triggers 1 decode error on interface stream.
			bad := &gnmipb.Notification{Timestamp: step, Prefix: gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters")}
			bad.Update = []*gnmipb.Update{
				{Path: gnmitest.Path("out-octets"), Val: gnmitest.Str("not-a-number")},
			}
			_ = send(&gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: bad}})
		case "lldp":
			sendAll(send, neighbor(step))
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	e, err := New(testConfig(t, srv, "arista-eos"), &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)),
		WithDialOptions(srv.DialOptions()), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)

	waitFor(t, func() bool {
		st := e.Stats()
		return st.ByStream["interface"].Updates >= 3 &&
			st.ByStream["interface"].Prefiltered == 2 &&
			st.ByStream["interface"].DecodeErrors == 1 &&
			st.ByStream["lldp"].Updates >= 2
	}, "per-stream interface and lldp stats populated")

	st := e.Stats()
	if got := st.ByStream["interface"]; got.Unmapped != 2 || got.Prefiltered != 2 || got.DecodeErrors != 1 {
		t.Fatalf("ByStream[interface] = %+v, want Unmapped=2 Prefiltered=2 DecodeErrors=1", got)
	}
	if got := st.ByStream["lldp"]; got.Prefiltered != 0 || got.DecodeErrors != 0 {
		t.Fatalf("ByStream[lldp] = %+v, want Prefiltered=0 DecodeErrors=0", got)
	}
	if _, hasEVPN := st.ByStream["evpn"]; hasEVPN {
		t.Fatalf("expected inactive domain evpn omitted from ByStream, got %+v", st.ByStream)
	}
	if st.Updates != func() uint64 {
		var sum uint64
		for _, ss := range st.ByStream {
			sum += ss.Updates
		}
		return sum
	}() {
		t.Fatalf("sum(ByStream.Updates) != global Updates: %+v", st)
	}
}

func TestEngine_DomainPolicyOptions_ThreadIntoStore(t *testing.T) {
	srv := gnmitest.New(t)
	cfg := testConfig(t, srv, "arista-eos")
	yes := true
	maxQ := 1
	cfg.Telemetry.Domains = map[string]config.DomainConfig{
		"qos":      {Enabled: &yes, DropsOnlyStore: &yes, MaxEntities: &maxQ},
		"hardware": {StoreAllComponents: &yes},
	}
	e, err := New(cfg, &sink{}, slog.New(slog.NewTextHandler(io.Discard, nil)), WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		e.Run(ctx)
	})
	st := e.Store()
	now := time.Now()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "fake1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 0, RecvTS: now},
		{Domain: semantic.DomainQoS, Device: "fake1", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.QoSQueueDroppedPkts, Uint: 5, RecvTS: now},
		{Domain: semantic.DomainQoS, Device: "fake1", Interface: "Ethernet1", NeighborKey: "2", Field: semantic.QoSQueueDroppedPkts, Uint: 9, RecvTS: now},
		{Domain: semantic.DomainHardware, Device: "fake1", Interface: "PORT0", Field: semantic.CompType, Str: "PORT", RecvTS: now},
	})
	q, ok := st.QoS("fake1")
	if !ok || len(q.Queues) != 1 || q.Queues[0].Queue != "1" {
		t.Fatalf("threaded QoS policy = (%+v, ok=%v), want only queue 1 (DropsOnlyStore + MaxEntities=1)", q, ok)
	}
	roll := st.StatsRollup()
	if roll.EntityCounts[semantic.DomainHardware] != 1 {
		t.Fatalf("threaded Hardware StoreAllComponents=true EntityCounts = %v, want 1", roll.EntityCounts)
	}
}

func TestEngine_LogDecodeErrors_IncludesDetailSuppressedCountAndClearsOnReload(t *testing.T) {
	srv := gnmitest.New(t)
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	e, err := New(testConfig(t, srv, "arista-eos"), &sink{}, logger, WithDialOptions(srv.DialOptions()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, r := range e.devices {
			_ = r.session.Close()
		}
	})
	t0 := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	now := t0
	e.now = func() time.Time { return now }
	detail := semantic.DecodeErrorDetail{Field: semantic.OpticRxPower, ValueType: "StringVal", Reason: "parse-float"}
	logged := func() string {
		t.Helper()
		logBuf.Reset()
		e.logDecodeErrors("fake1", "optics", 1, detail)
		return logBuf.String()
	}

	first := logged()
	for _, want := range []string{`"device":"fake1"`, `"stream":"optics"`, `"count":1`, `"suppressed":0`,
		`"field":"` + string(semantic.OpticRxPower) + `"`, `"value_type":"StringVal"`, `"reason":"parse-float"`} {
		if !strings.Contains(first, want) {
			t.Errorf("first log missing %s: %s", want, first)
		}
	}
	for i := range 2 {
		if got := logged(); got != "" {
			t.Fatalf("throttled call %d logged: %s", i, got)
		}
	}
	now = t0.Add(5 * time.Minute)
	if got := logged(); !strings.Contains(got, `"suppressed":2`) {
		t.Fatalf("want suppressed=2: %s", got)
	}

	// A suppressed count and window do not survive a clear.
	logged()
	e.clearDecodeErrLog("fake1")
	if got := logged(); !strings.Contains(got, `"suppressed":0`) {
		t.Fatalf("want fresh window after clear: %s", got)
	}

	// Nor a Reload that changes the device.
	logged()
	res, err := e.Reload(testConfig(t, srv, "juniper-junos"))
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Changed) != 1 {
		t.Fatalf("Changed = %v", res.Changed)
	}
	if got := logged(); !strings.Contains(got, `"suppressed":0`) {
		t.Fatalf("want fresh window after reload: %s", got)
	}
}
