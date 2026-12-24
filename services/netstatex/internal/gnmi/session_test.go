package gnmi

import (
	"context"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/mem"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

type recorder struct {
	mu        sync.Mutex
	states    map[string][]StreamState
	errs      map[string][]error
	responses map[string][]*gnmipb.SubscribeResponse
}

func newRecorder() *recorder {
	return &recorder{
		states:    map[string][]StreamState{},
		errs:      map[string][]error{},
		responses: map[string][]*gnmipb.SubscribeResponse{},
	}
}

func (r *recorder) OnState(_ string, stream string, st StreamState, err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.states[stream] = append(r.states[stream], st)
	if err != nil {
		r.errs[stream] = append(r.errs[stream], err)
	}
}

func (r *recorder) firstErr(stream string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.errs[stream]) == 0 {
		return nil
	}
	return r.errs[stream][0]
}

func (r *recorder) OnResponse(_ string, stream string, resp *gnmipb.SubscribeResponse, _ time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.responses[stream] = append(r.responses[stream], resp)
}

func (r *recorder) count(stream string, st StreamState) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, s := range r.states[stream] {
		if s == st {
			n++
		}
	}
	return n
}

func (r *recorder) nResponses(stream string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.responses[stream])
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

func octets(iface string, v uint64, ts int64) *gnmipb.SubscribeResponse {
	return gnmitest.Update(ts, gnmitest.Path("interfaces", "interface[name="+iface+"]", "state", "counters", "in-octets"), gnmitest.Uint(v))
}

func testConfig(srv *gnmitest.Server) Config {
	return Config{
		Name: "fake", Address: srv.Address(), Username: "u", Password: "p",
		Encoding:    gnmipb.Encoding_JSON_IETF,
		Backoff:     Backoff{Min: 10 * time.Millisecond, Max: 40 * time.Millisecond},
		DialOptions: srv.DialOptions(),
	}
}

func counterStream() Stream {
	return Stream{Name: "interface", Subscriptions: []*gnmipb.Subscription{{
		Path: gnmitest.Path("interfaces", "interface", "state", "counters"), Mode: gnmipb.SubscriptionMode_SAMPLE, SampleInterval: uint64(time.Second)}}}
}

func lldpStream() Stream {
	return Stream{Name: "lldp", Subscriptions: []*gnmipb.Subscription{{
		Path: gnmitest.Path("lldp", "interfaces", "interface", "neighbors"), Mode: gnmipb.SubscriptionMode_ON_CHANGE}}}
}

func TestCapabilities_returnsServerModelsAndSendsCredentials(t *testing.T) {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{GNMIVersion: "0.7.0",
		SupportedModels: []*gnmipb.ModelData{{Name: "openconfig-interfaces", Version: "3.7.2"}}}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	caps, err := s.Capabilities(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if caps.GNMIVersion != "0.7.0" || len(caps.SupportedModels) != 1 {
		t.Fatalf("caps = %v", caps)
	}
	if u, p := srv.LastCredentials(); u != "u" || p != "p" {
		t.Fatalf("credentials seen by server = %q/%q", u, p)
	}
}

func TestRun_deliversResponsesAndStateTransitions(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		sl := req.GetSubscribe()
		if len(sl.GetSubscription()) != 1 || sl.GetMode() != gnmipb.SubscriptionList_STREAM || sl.GetEncoding() != gnmipb.Encoding_JSON_IETF {
			return status.Errorf(codes.InvalidArgument, "unexpected request %v", sl)
		}
		_ = send(octets("Management1", 100, 1))
		_ = send(gnmitest.Sync())
		_ = send(octets("Management1", 200, 2))
		<-ctx.Done()
		return nil
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rec); close(done) }()

	waitFor(t, func() bool { return rec.nResponses("interface") == 3 }, "3 responses")
	if rec.count("interface", StreamConnected) != 1 || rec.count("interface", StreamSynced) != 1 {
		t.Fatalf("states = %v", rec.states["interface"])
	}
	if u, _ := srv.LastCredentials(); u != "u" {
		t.Fatalf("subscribe did not carry credentials")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not return after cancel")
	}
}

func TestRun_reconnectsAfterStreamFailure(t *testing.T) {
	srv := gnmitest.New(t)
	var calls int
	var mu sync.Mutex
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n == 1 {
			_ = send(octets("Management1", 100, 1))
			return status.Error(codes.Unavailable, "simulated drop")
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.Run(ctx, []Stream{counterStream()}, rec)

	waitFor(t, func() bool { return rec.count("interface", StreamSynced) == 1 }, "sync after reconnect")
	if rec.count("interface", StreamDisconnected) < 1 || rec.count("interface", StreamConnected) != 2 || srv.SubscribeCalls() != 2 {
		t.Fatalf("states = %v, subscribe calls = %d", rec.states["interface"], srv.SubscribeCalls())
	}
}

func TestRun_streamsFailIndependently(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "lldp" {
			return status.Error(codes.InvalidArgument, "path not supported")
		}
		_ = send(octets("Management1", 100, 1))
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.Run(ctx, []Stream{counterStream(), lldpStream()}, rec)

	waitFor(t, func() bool {
		return rec.count("interface", StreamSynced) == 1 && rec.count("lldp", StreamDisconnected) >= 3
	}, "interface synced while lldp keeps retrying")
	if rec.count("lldp", StreamSynced) != 0 || rec.nResponses("interface") != 2 {
		t.Fatalf("lldp states = %v, interface responses = %d", rec.states["lldp"], rec.nResponses("interface"))
	}
}

func TestOnce_collectsUpdatesUntilSync(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetMode() != gnmipb.SubscriptionList_ONCE {
			return status.Error(codes.InvalidArgument, "want ONCE")
		}
		_ = send(octets("Management1", 1, 1))
		_ = send(octets("Ethernet1", 2, 1))
		_ = send(gnmitest.Sync())
		return nil
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	resps, err := s.Once(context.Background(), counterStream().Subscriptions)
	if err != nil || len(resps) != 2 {
		t.Fatalf("Once = %d responses, %v", len(resps), err)
	}
}

func TestBackoff_delayIsBoundedAndGrows(t *testing.T) {
	b := Backoff{Min: time.Second, Max: time.Minute}
	prev := time.Duration(0)
	for attempt := 0; attempt < 12; attempt++ {
		d := b.delay(attempt)
		if d < b.Min/2 || d > b.Max {
			t.Fatalf("attempt %d: delay %v outside [%v, %v]", attempt, d, b.Min/2, b.Max)
		}
		if attempt > 0 && attempt < 5 && d < prev/2 {
			t.Fatalf("attempt %d: delay %v did not grow (prev %v)", attempt, d, prev)
		}
		prev = d
	}
	if b.delay(20) < b.Max/2 {
		t.Fatalf("late attempts should sit near Max, got %v", b.delay(20))
	}
}

// timing records the two instants the store compares at sync: when the connect
// signal fired (its connectedAt) and the receive stamp of the first response
// (the LastSeen of whatever that response carried).
type timing struct {
	*recorder
	connectedAt time.Time
	firstRecv   time.Time
}

func (h *timing) OnState(d, s string, st StreamState, err error) {
	if st == StreamConnected {
		h.connectedAt = time.Now()
	}
	h.recorder.OnState(d, s, st, err)
}

func (h *timing) OnResponse(d, s string, resp *gnmipb.SubscribeResponse, recv time.Time) {
	if h.firstRecv.IsZero() {
		h.firstRecv = recv
	}
	h.recorder.OnResponse(d, s, resp, recv)
}

// Junos delivers one LLDP neighbour per response and never repeats it under
// ON_CHANGE; the store reconciles away at sync whatever was last seen before
// the connect signal, so the first response must not carry a receive stamp
// earlier than the signal that announces it.
func TestRun_firstResponseIsNotStampedBeforeTheConnectSignal(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(octets("Management1", 100, 1))
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	h := &timing{recorder: newRecorder()}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.Run(ctx, []Stream{counterStream()}, h)

	waitFor(t, func() bool { return h.nResponses("interface") == 2 }, "2 responses")
	if h.connectedAt.IsZero() || h.firstRecv.Before(h.connectedAt) {
		t.Fatalf("first response stamped %s, connect signal at %s: the store would reconcile that response's entities away at sync", h.firstRecv.Format(time.RFC3339Nano), h.connectedAt.Format(time.RFC3339Nano))
	}
}

func TestRun_silentSubscribeIsRetriedAfterSyncTimeout(t *testing.T) {
	// A device that accepts the Subscribe RPC but never sends a first response
	// (seen on a Junos IS-IS sensor) must not pin the stream in Connecting forever.
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if srv.SubscribeCalls() == 1 {
			<-ctx.Done() // silent: no update, no sync
			return nil
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(srv)
	cfg.SyncTimeout = 50 * time.Millisecond
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.Run(ctx, []Stream{lldpStream()}, rec)

	waitFor(t, func() bool { return rec.count("lldp", StreamSynced) == 1 }, "sync after the silent attempt timed out")
	if rec.count("lldp", StreamDisconnected) < 1 || srv.SubscribeCalls() < 2 {
		t.Fatalf("states = %v, subscribe calls = %d", rec.states["lldp"], srv.SubscribeCalls())
	}
}

func TestRedial_disconnectsEveryStreamAndResubscribes(t *testing.T) {
	// A silently dead path never errors on its own; Redial drops the connection so
	// every stream, ON_CHANGE ones included, reports a disconnect and subscribes again.
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.Run(ctx, []Stream{counterStream(), lldpStream()}, rec)
	waitFor(t, func() bool { return rec.count("interface", StreamSynced) == 1 && rec.count("lldp", StreamSynced) == 1 }, "first sync")

	s.Redial()
	waitFor(t, func() bool { return rec.count("interface", StreamSynced) == 2 && rec.count("lldp", StreamSynced) == 2 }, "sync after redial")
	if rec.count("interface", StreamDisconnected) != 1 || rec.count("lldp", StreamDisconnected) != 1 || srv.SubscribeCalls() != 4 {
		t.Fatalf("states = %v, subscribe calls = %d", rec.states, srv.SubscribeCalls())
	}
}

func TestRedial_afterCloseIsANoOp(t *testing.T) {
	srv := gnmitest.New(t)
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	_ = s.Close()
	s.Redial()
	if _, err := s.Capabilities(context.Background()); err == nil {
		t.Fatal("a closed session must stay closed after Redial")
	}
}

func TestDial_defaultMaxRecvMsgSize_acceptsMessageAbove4MiB(t *testing.T) {
	srv := gnmitest.New(t)
	payload := strings.Repeat("a", 5<<20) // 5 MiB, above grpc-go's 4 MiB default
	srv.OnSubscribe = func(_ context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if err := send(gnmitest.Update(1, gnmitest.Path("system", "state", "hostname"), gnmitest.Str(payload))); err != nil {
			return err
		}
		return send(gnmitest.Sync())
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	resps, err := s.Once(context.Background(), counterStream().Subscriptions)
	if err != nil {
		t.Fatalf("Once failed on 5 MiB response: %v", err)
	}
	if len(resps) != 1 {
		t.Fatalf("got %d responses, want 1", len(resps))
	}
	if s.cfg.MaxRecvMsgSize != DefaultMaxRecvMsgSize || DefaultMaxRecvMsgSize != 16<<20 {
		t.Fatalf("MaxRecvMsgSize = %d (default %d), want 16 MiB (%d)", s.cfg.MaxRecvMsgSize, DefaultMaxRecvMsgSize, 16<<20)
	}
}

func TestDial_maxRecvMsgSize_rejectsOversizedStreamResponse(t *testing.T) {
	srv := gnmitest.New(t)
	payload := strings.Repeat("b", 2048)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if err := send(gnmitest.Update(1, gnmitest.Path("system", "state", "hostname"), gnmitest.Str(payload))); err != nil {
			return err
		}
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(srv)
	cfg.MaxRecvMsgSize = 1024
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.Run(ctx, []Stream{counterStream()}, rec)

	waitFor(t, func() bool { return rec.count("interface", StreamDisconnected) >= 1 }, "disconnect on oversized response")
	err = rec.firstErr("interface")
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("disconnect error = %v (code %v), want ResourceExhausted", err, status.Code(err))
	}
}

// runPrefiltered streams one counter update through a session whose Prefilter
// is filter and returns the first response the handler got.
func runPrefiltered(t *testing.T, srv *gnmitest.Server, filter func(dst, msg []byte) ([]byte, bool)) *gnmipb.SubscribeResponse {
	t.Helper()
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(octets("Management1", 100, 1))
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(srv)
	cfg.Prefilter = filter
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done; _ = s.Close() })
	waitFor(t, func() bool { return rec.nResponses("interface") == 1 }, "the first response")
	rec.mu.Lock()
	defer rec.mu.Unlock()
	return rec.responses["interface"][0]
}

func TestRun_prefilter_handlerGetsTheBytesTheFilterChose(t *testing.T) {
	want := octets("Management1", 999, 2)
	wantBytes, err := proto.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var seen []byte
	got := runPrefiltered(t, gnmitest.New(t), func(dst, msg []byte) ([]byte, bool) {
		mu.Lock()
		seen = append([]byte{}, msg...)
		mu.Unlock()
		return append(dst, wantBytes...), true
	})
	if !proto.Equal(got, want) {
		t.Fatalf("handler got %v; want the filter's replacement %v", got, want)
	}
	mu.Lock()
	defer mu.Unlock()
	sent := &gnmipb.SubscribeResponse{}
	if err := proto.Unmarshal(seen, sent); err != nil || !proto.Equal(sent, octets("Management1", 100, 1)) {
		t.Fatalf("the filter saw %v (%v); want the wire bytes of the response sent", sent, err)
	}
}

// Forcing a codec must not change what the devices see: gRPC appends a forced
// codec's name to the content-type, so the name stays empty.
func TestRun_prefilter_leavesTheRequestContentTypeAlone(t *testing.T) {
	srv := gnmitest.New(t)
	got := runPrefiltered(t, srv, func(dst, _ []byte) ([]byte, bool) { return dst, false })
	if ct := srv.LastContentType(); ct != "application/grpc" {
		t.Fatalf("content-type %q; want application/grpc, as without a prefilter", ct)
	}
	if !proto.Equal(got, octets("Management1", 100, 1)) {
		t.Fatalf("handler got %v; want the response as sent", got)
	}
}

func TestOnce_prefilter_isNotApplied(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(_ context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(octets("Management1", 100, 1))
		_ = send(gnmitest.Sync())
		return nil
	}
	var calls atomic.Int32
	cfg := testConfig(srv)
	cfg.Prefilter = func(dst, _ []byte) ([]byte, bool) { calls.Add(1); return dst, false }
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	resps, err := s.Once(context.Background(), counterStream().Subscriptions)
	if err != nil || len(resps) != 1 || calls.Load() != 0 {
		t.Fatalf("Once = %d responses, %v, %d prefilter calls; want 1, nil, 0", len(resps), err, calls.Load())
	}
}

// A filter that hands back bytes that do not decode must cost nothing: the
// message is decoded as received instead of failing the stream.
func TestRun_prefilter_undecodableReplacement_fallsBackToTheMessageAsSent(t *testing.T) {
	got := runPrefiltered(t, gnmitest.New(t), func(dst, _ []byte) ([]byte, bool) {
		return append(dst, 0xff, 0xff, 0xff), true
	})
	if !proto.Equal(got, octets("Management1", 100, 1)) {
		t.Fatalf("handler got %v; want the response as sent", got)
	}
}

func TestPrefilterCodec_dropsOversizedScratchBuffer(t *testing.T) {
	smallResp := octets("Management1", 100, 1)
	smallWire, err := proto.Marshal(smallResp)
	if err != nil {
		t.Fatal(err)
	}
	bigResp := gnmitest.Update(1, gnmitest.Path("system", "state", "hostname"), gnmitest.Str(strings.Repeat("x", maxPooledScratchCap+4096)))
	bigWire, err := proto.Marshal(bigResp)
	if err != nil {
		t.Fatal(err)
	}
	if len(bigWire) <= maxPooledScratchCap {
		t.Fatalf("test fixture wire size = %d, want > %d", len(bigWire), maxPooledScratchCap)
	}

	var seenOversized int
	bigCodec := prefilterCodec{filter: func(dst, msg []byte) ([]byte, bool) {
		return append(dst, msg...), true
	}}
	probeCodec := prefilterCodec{filter: func(dst, msg []byte) ([]byte, bool) {
		if cap(dst) > maxPooledScratchCap {
			seenOversized++
		}
		return dst, false
	}}

	for range 20 {
		var bigOut gnmipb.SubscribeResponse
		if err := bigCodec.Unmarshal(mem.BufferSlice{mem.SliceBuffer(bigWire)}, &bigOut); err != nil {
			t.Fatalf("big Unmarshal: %v", err)
		}
		var smallOut gnmipb.SubscribeResponse
		if err := probeCodec.Unmarshal(mem.BufferSlice{mem.SliceBuffer(smallWire)}, &smallOut); err != nil {
			t.Fatalf("small Unmarshal: %v", err)
		}
	}
	if seenOversized > 0 {
		t.Fatalf("oversized scratch buffer (>%d bytes) returned to sync.Pool %d/20 times", maxPooledScratchCap, seenOversized)
	}

	// Normal-sized buffers (<= maxPooledScratchCap) must still be recycled.
	medResp := gnmitest.Update(1, gnmitest.Path("system", "state", "hostname"), gnmitest.Str(strings.Repeat("y", 2048)))
	medWire, err := proto.Marshal(medResp)
	if err != nil {
		t.Fatal(err)
	}
	var reused int
	reuseCodec := prefilterCodec{filter: func(dst, msg []byte) ([]byte, bool) {
		if cap(dst) >= len(medWire) && cap(dst) <= maxPooledScratchCap {
			reused++
		}
		return append(dst, msg...), true
	}}
	for range 20 {
		var out gnmipb.SubscribeResponse
		if err := reuseCodec.Unmarshal(mem.BufferSlice{mem.SliceBuffer(medWire)}, &out); err != nil {
			t.Fatalf("med Unmarshal: %v", err)
		}
	}
	if reused == 0 {
		t.Fatal("normal-sized scratch buffer was never recycled by sync.Pool")
	}
}

type rawRecorder struct {
	*recorder
	mu           sync.Mutex
	connectedAt  time.Time
	firstRawRecv time.Time
	rawSeen      int
	rawHandled   int
	handle       func(stream string, raw []byte) bool
}

func (r *rawRecorder) OnState(d, s string, st StreamState, err error) {
	if st == StreamConnected {
		r.mu.Lock()
		if r.connectedAt.IsZero() {
			r.connectedAt = time.Now()
		}
		r.mu.Unlock()
	}
	r.recorder.OnState(d, s, st, err)
}

func (r *rawRecorder) OnRawResponse(_, stream string, raw []byte, recv time.Time) bool {
	r.mu.Lock()
	r.rawSeen++
	if r.firstRawRecv.IsZero() {
		r.firstRawRecv = recv
	}
	fn := r.handle
	r.mu.Unlock()
	ok := fn != nil && fn(stream, raw)
	if ok {
		r.mu.Lock()
		r.rawHandled++
		r.mu.Unlock()
	}
	return ok
}

func TestRun_rawHandler_fastPathAndTransparentFallback(t *testing.T) {
	srv := gnmitest.New(t)
	counter1 := octets("Ethernet1", 100, 1)
	operUp := gnmitest.Update(2, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "oper-status"), gnmitest.Str("UP"))
	counter2 := octets("Ethernet1", 200, 3)

	c1Wire, err := proto.Marshal(counter1)
	if err != nil {
		t.Fatal(err)
	}
	c2Wire, err := proto.Marshal(counter2)
	if err != nil {
		t.Fatal(err)
	}

	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(counter1)
		_ = send(operUp)
		_ = send(gnmitest.Sync())
		_ = send(counter2)
		<-ctx.Done()
		return nil
	}

	var prefilterCalls atomic.Int32
	cfg := testConfig(srv)
	cfg.Prefilter = func(dst, _ []byte) ([]byte, bool) {
		prefilterCalls.Add(1)
		return dst, false
	}
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	rr := &rawRecorder{
		recorder: newRecorder(),
		handle: func(_ string, raw []byte) bool {
			return string(raw) == string(c1Wire) || string(raw) == string(c2Wire)
		},
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rr); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool {
		rr.mu.Lock()
		defer rr.mu.Unlock()
		return rr.rawHandled == 2 && rr.nResponses("interface") == 2 && rr.count("interface", StreamSynced) == 1
	}, "2 raw-handled counter messages + 2 fallback messages (operUp, sync)")

	rr.mu.Lock()
	defer rr.mu.Unlock()
	if rr.rawSeen != 4 {
		t.Fatalf("rawSeen = %d; want 4", rr.rawSeen)
	}
	if got := prefilterCalls.Load(); got != 2 {
		t.Fatalf("prefilter calls = %d; want 2 (only fallback messages)", got)
	}
	if rr.connectedAt.IsZero() || rr.firstRawRecv.Before(rr.connectedAt) {
		t.Fatalf("first raw recv %s before StreamConnected %s", rr.firstRawRecv, rr.connectedAt)
	}
	if ct := srv.LastContentType(); ct != "application/grpc" {
		t.Fatalf("content-type = %q; want application/grpc", ct)
	}
}

func TestRun_skipPrefilter_bypassesPrefilterAndRawHandler(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(octets("Management1", 100, 1))
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	var prefilterCalls atomic.Int32
	cfg := testConfig(srv)
	cfg.Prefilter = func(dst, _ []byte) ([]byte, bool) {
		prefilterCalls.Add(1)
		return dst, false
	}
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	rr := &rawRecorder{
		recorder: newRecorder(),
		handle:   func(string, []byte) bool { return true },
	}
	st := lldpStream()
	st.SkipPrefilter = true
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{st}, rr); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool { return rr.nResponses("lldp") == 2 && rr.count("lldp", StreamSynced) == 1 }, "2 responses on SkipPrefilter stream")
	rr.mu.Lock()
	defer rr.mu.Unlock()
	if rr.rawSeen != 0 || prefilterCalls.Load() != 0 {
		t.Fatalf("SkipPrefilter stream invoked rawSeen=%d prefilterCalls=%d; want 0, 0", rr.rawSeen, prefilterCalls.Load())
	}
}

func TestRun_rawHandler_withoutPrefilterAndSyncTimeout(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if srv.SubscribeCalls() == 1 {
			<-ctx.Done() // trigger SyncTimeout on raw loop
			return nil
		}
		_ = send(octets("Management1", 100, 1))
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(srv)
	cfg.SyncTimeout = 50 * time.Millisecond
	// Prefilter intentionally nil: raw fallback must decode directly via proto.Unmarshal.
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	rr := &rawRecorder{
		recorder: newRecorder(),
		handle:   func(string, []byte) bool { return false },
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rr); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool {
		return rr.count("interface", StreamSynced) == 1 && rr.nResponses("interface") == 2
	}, "sync and fallback responses without Prefilter")
	if rr.count("interface", StreamDisconnected) < 1 {
		rr.mu.Lock()
		got := append([]StreamState(nil), rr.states["interface"]...)
		rr.mu.Unlock()
		t.Fatalf("expected SyncTimeout disconnect before retry; states = %v", got)
	}
}

func TestRun_startDelayHoldsTheFirstSubscribeOnly(t *testing.T) {
	const delay = 150 * time.Millisecond
	srv := gnmitest.New(t)
	var mu sync.Mutex
	var subscribed []time.Time
	srv.OnSubscribe = func(context.Context, *gnmipb.SubscribeRequest, gnmitest.Sender) error {
		mu.Lock()
		defer mu.Unlock()
		subscribed = append(subscribed, time.Now())
		return status.Error(codes.Unavailable, "drop") // makes the stream reconnect
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	st := counterStream()
	st.StartDelay = delay
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	start := time.Now()
	go func() { s.Run(ctx, []Stream{st}, newRecorder()); close(done) }()
	waitFor(t, func() bool { mu.Lock(); defer mu.Unlock(); return len(subscribed) >= 3 }, "two reconnects")
	cancel()
	<-done
	if d := subscribed[0].Sub(start); d < delay {
		t.Errorf("first subscribe after %v, want at least %v", d, delay)
	}
	// Backoff is at most 40 ms here: a delay repeated on each attempt would exceed it.
	if d := subscribed[2].Sub(subscribed[0]); d >= 2*delay {
		t.Errorf("two reconnects took %v: the delay must not apply to them", d)
	}
}

func TestRun_cancelDuringStartDelayReturnsWithoutSubscribing(t *testing.T) {
	srv := gnmitest.New(t)
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	st := counterStream()
	st.StartDelay = time.Hour
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{st}, newRecorder()); close(done) }()
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Run did not return: shutdown would hang for the length of the delay")
	}
	if n := srv.SubscribeCalls(); n != 0 {
		t.Errorf("subscribe calls = %d, want 0", n)
	}
}

func TestRun_nudgeRunsOnlyWhileAStreamIsConnected(t *testing.T) {
	srv := gnmitest.New(t)
	var allow atomic.Bool
	var gotEnc atomic.Int32
	drop := make(chan struct{})
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if !allow.Load() {
			return status.Error(codes.Unavailable, "refused")
		}
		if err := send(gnmitest.Sync()); err != nil {
			return err
		}
		select {
		case <-drop:
			return status.Error(codes.Unavailable, "dropped")
		case <-ctx.Done():
			return nil
		}
	}
	srv.OnGet = func(_ context.Context, req *gnmipb.GetRequest) (*gnmipb.GetResponse, error) {
		gotEnc.Store(int32(req.GetEncoding()))
		return nil, status.Error(codes.Unimplemented, "unsupported encoding")
	}
	cfg := testConfig(srv)
	cfg.Nudge = 50 * time.Millisecond
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool { return srv.SubscribeCalls() >= 2 }, "refused subscribes")
	time.Sleep(150 * time.Millisecond)
	if got := srv.NudgeCalls(); got != 0 {
		t.Fatalf("nudge calls while disconnected = %d, want 0", got)
	}

	allow.Store(true)
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && srv.NudgeCalls() < 3 {
		time.Sleep(10 * time.Millisecond)
	}
	if got := srv.NudgeCalls(); got < 3 {
		t.Fatalf("nudge calls within 1 s of connect = %d, want >= 3", got)
	}
	if u, p := srv.LastCredentials(); u != "u" || p != "p" {
		t.Fatalf("nudge credentials = %q/%q, want u/p", u, p)
	}
	if got := gnmipb.Encoding(gotEnc.Load()); got != gnmipb.Encoding_PROTO {
		t.Fatalf("nudge Get encoding = %v, want PROTO", got)
	}

	// Dropping the stream must pause nudging again until another stream connects.
	discBefore := rec.count("interface", StreamDisconnected)
	allow.Store(false)
	close(drop)
	waitFor(t, func() bool { return rec.count("interface", StreamDisconnected) > discBefore }, "disconnect after drop")
	time.Sleep(80 * time.Millisecond) // let any in-flight tick finish
	afterDrop := srv.NudgeCalls()
	time.Sleep(180 * time.Millisecond)
	if got := srv.NudgeCalls(); got != afterDrop {
		t.Fatalf("nudge calls kept firing after disconnect: %d -> %d", afterDrop, got)
	}
}

func TestRun_nudgeNeverOverlapsAndStopsOnCancel(t *testing.T) {
	srv := gnmitest.New(t)
	var inFlight, maxInFlight atomic.Int32
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	srv.OnGet = func(ctx context.Context, _ *gnmipb.GetRequest) (*gnmipb.GetResponse, error) {
		cur := inFlight.Add(1)
		for {
			prev := maxInFlight.Load()
			if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer inFlight.Add(-1)
		<-ctx.Done()
		return nil, ctx.Err()
	}
	cfg := testConfig(srv)
	cfg.Nudge = 50 * time.Millisecond
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, newRecorder()); close(done) }()

	waitFor(t, func() bool { return srv.NudgeCalls() >= 2 }, "at least two sequential timed-out nudges")
	time.Sleep(500 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Run did not return within 1 s of cancel")
	}
	if got := maxInFlight.Load(); got != 1 {
		t.Fatalf("max in-flight nudge calls = %d, want 1", got)
	}
}

func TestRun_nudgeFailureDoesNotDisturbTheStream(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		for i := range 3 {
			if err := send(octets("et-0/0/0", uint64(i+1), int64(i+1))); err != nil {
				return err
			}
			time.Sleep(40 * time.Millisecond)
		}
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(srv)
	cfg.Nudge = 30 * time.Millisecond
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool { return rec.nResponses("interface") >= 4 && srv.NudgeCalls() >= 2 }, "3 stream responses plus sync and failed nudges")
	if got := rec.count("interface", StreamDisconnected); got != 0 {
		t.Fatalf("StreamDisconnected = %d, want 0", got)
	}
}

func TestRun_noNudgeByDefault(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool { return rec.count("interface", StreamSynced) == 1 }, "synced")
	time.Sleep(300 * time.Millisecond)
	if got := srv.NudgeCalls(); got != 0 {
		t.Fatalf("nudge calls when disabled = %d, want 0", got)
	}
}

func TestRun_nudgeContinuesAfterRedial(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(srv)
	cfg.Nudge = 50 * time.Millisecond
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool { return rec.count("interface", StreamSynced) == 1 && srv.NudgeCalls() >= 2 }, "initial sync and nudges")
	s.Redial()
	waitFor(t, func() bool { return rec.count("interface", StreamSynced) >= 2 }, "resync after redial")
	afterRedial := srv.NudgeCalls()
	waitFor(t, func() bool { return srv.NudgeCalls() >= afterRedial+2 }, "nudges on new connection after redial")
}

func TestSession_subscribe_syncTimeoutBoundsBlockedSubscribeAndSend(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()
	// Accept TCP connections but never complete HTTP/2 handshake so Subscribe/Send blocks.
	accepted := make(chan net.Conn, 4)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			accepted <- c
		}
	}()
	t.Cleanup(func() {
		_ = ln.Close()
		for {
			select {
			case c := <-accepted:
				_ = c.Close()
			default:
				return
			}
		}
	})

	s, err := Dial(Config{
		Name:        "blackhole",
		Address:     ln.Addr().String(),
		Username:    "u",
		Password:    "p",
		Encoding:    gnmipb.Encoding_JSON_IETF,
		SyncTimeout: 40 * time.Millisecond,
		DialOptions: []grpc.DialOption{grpc.WithDefaultCallOptions(grpc.WaitForReady(true))},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	parentCtx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err = s.subscribe(parentCtx, counterStream(), newRecorder())
	elapsed := time.Since(start)
	if err == nil || !strings.Contains(err.Error(), "no sync_response") {
		t.Fatalf("subscribe err = %v (elapsed %v), want no sync_response timeout", err, elapsed)
	}
	if elapsed >= 300*time.Millisecond {
		t.Fatalf("subscribe took %v, expected bounded by SyncTimeout=40ms", elapsed)
	}
}

func TestRun_immediateSyncThenError_increasesBackoff(t *testing.T) {
	srv := gnmitest.New(t)
	var mu sync.Mutex
	var calls []time.Time
	srv.OnSubscribe = func(_ context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		mu.Lock()
		calls = append(calls, time.Now())
		mu.Unlock()
		_ = send(gnmitest.Sync())
		return status.Error(codes.Unavailable, "immediate bounce after sync")
	}
	cfg := testConfig(srv)
	cfg.Backoff = Backoff{Min: 20 * time.Millisecond, Max: 320 * time.Millisecond}
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{counterStream()}, newRecorder()); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(calls) >= 5
	}, "5 immediate sync-then-error attempts")
	cancel()
	<-done

	mu.Lock()
	gap34 := calls[4].Sub(calls[3]) // after 4th attempt (attempt=3 => delay in [80ms, 160ms])
	mu.Unlock()
	// Without the fix, attempt resets to 0 on every sync so delay(0) is in [10ms, 20ms].
	if gap34 < 50*time.Millisecond {
		t.Fatalf("backoff did not grow across immediate sync-then-error cycles: 4th->5th gap = %v, want >= 50ms", gap34)
	}
}

func TestRun_activeInitialDumpExtendsSyncTimeoutUntilSync(t *testing.T) {
	// A healthy large initial dump (e.g. Junos 5,300-notification LSDB sharing a
	// connection with 13 other streams) that actively streams notifications past
	// a single SyncTimeout window must NOT be killed mid-dump while making progress.
	for _, tc := range []struct {
		name   string
		useRaw bool
	}{
		{"standard_stream", false},
		{"raw_handler", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := gnmitest.New(t)
			srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
				// 8 updates * 15ms = 120ms (> SyncTimeout=45ms, < 5*SyncTimeout=225ms)
				for i := range 8 {
					select {
					case <-time.After(15 * time.Millisecond):
					case <-ctx.Done():
						return ctx.Err()
					}
					if err := send(octets("Management1", uint64(i+1), int64(i+1))); err != nil {
						return err
					}
				}
				if err := send(gnmitest.Sync()); err != nil {
					return err
				}
				<-ctx.Done()
				return nil
			}
			cfg := testConfig(srv)
			cfg.SyncTimeout = 45 * time.Millisecond
			s, err := Dial(cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = s.Close() }()

			rec := newRecorder()
			var h Handler = rec
			st := lldpStream()
			if tc.useRaw {
				st = counterStream()
				h = &rawRecorder{
					recorder: rec,
					handle:   func(string, []byte) bool { return false },
				}
			}

			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			done := make(chan struct{})
			go func() { s.Run(ctx, []Stream{st}, h); close(done) }()
			t.Cleanup(func() { cancel(); <-done })

			waitFor(t, func() bool { return rec.count(st.Name, StreamSynced) == 1 }, "active dump reaches StreamSynced")
			if got := rec.count(st.Name, StreamDisconnected); got != 0 {
				t.Fatalf("active dump disconnected %d times before sync (SyncTimeout killed active stream)", got)
			}
		})
	}
}

func TestRun_trickleWithoutSyncStillHitsMaxSyncCap(t *testing.T) {
	// Even if a broken target trickles updates forever without sending sync_response,
	// the hard cap (5 * SyncTimeout) must still terminate and retry the stream.
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if srv.SubscribeCalls() == 1 {
			tk := time.NewTicker(10 * time.Millisecond)
			defer tk.Stop()
			for i := 1; ; i++ {
				select {
				case <-tk.C:
					if err := send(octets("Management1", uint64(i), int64(i))); err != nil {
						return err
					}
				case <-ctx.Done():
					return ctx.Err()
				}
			}
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	cfg := testConfig(srv)
	cfg.SyncTimeout = 35 * time.Millisecond // max cap = 175ms
	cfg.Backoff = Backoff{Min: 10 * time.Millisecond, Max: 50 * time.Millisecond}
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	rec := newRecorder()
	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{lldpStream()}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool { return rec.count("lldp", StreamSynced) == 1 }, "retry syncs after max sync cap")
	elapsed := time.Since(start)
	if srv.SubscribeCalls() < 2 {
		t.Fatalf("SubscribeCalls = %d, want >= 2", srv.SubscribeCalls())
	}
	if elapsed < 4*cfg.SyncTimeout {
		t.Fatalf("timed out too early (%v), expected max sync cap near %v", elapsed, 5*cfg.SyncTimeout)
	}
}

type trackedConn struct {
	net.Conn
	open   *atomic.Int32
	closed atomic.Bool
}

func (c *trackedConn) Close() error {
	if c.closed.CompareAndSwap(false, true) {
		c.open.Add(-1)
	}
	return c.Conn.Close()
}

func TestRun_dedicatedConn_usesSeparateTransportAndClosesOnDropRedialAndCancel(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := gnmitest.Listen(ln)
	t.Cleanup(func() { srv.Stop(); _ = ln.Close() })

	var lsdbCalls atomic.Int32
	dropLSDB := make(chan struct{})
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		first := req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName()
		if first == "lldp" {
			n := lsdbCalls.Add(1)
			_ = send(gnmitest.Sync())
			if n == 1 {
				select {
				case <-dropLSDB:
					return status.Error(codes.Unavailable, "simulated dedicated drop")
				case <-ctx.Done():
					return nil
				}
			}
			<-ctx.Done()
			return nil
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}

	var dials, openConns atomic.Int32
	cfg := Config{
		Name:     "ded",
		Address:  ln.Addr().String(),
		Username: "u",
		Password: "p",
		Encoding: gnmipb.Encoding_JSON_IETF,
		Backoff:  Backoff{Min: 10 * time.Millisecond, Max: 40 * time.Millisecond},
		DialOptions: []grpc.DialOption{
			grpc.WithContextDialer(func(ctx context.Context, addr string) (net.Conn, error) {
				var d net.Dialer
				c, err := d.DialContext(ctx, "tcp", addr)
				if err != nil {
					return nil, err
				}
				dials.Add(1)
				openConns.Add(1)
				return &trackedConn{Conn: c, open: &openConns}, nil
			}),
		},
	}
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}

	shared := counterStream()
	dedicated := lldpStream()
	dedicated.DedicatedConn = true

	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{shared, dedicated}, rec); close(done) }()

	waitFor(t, func() bool {
		return rec.count("interface", StreamSynced) == 1 && rec.count("lldp", StreamSynced) == 1
	}, "both shared and dedicated streams synced")

	if got := dials.Load(); got != 2 {
		t.Fatalf("transport dials = %d, want 2 (1 shared + 1 dedicated)", got)
	}
	if got := openConns.Load(); got != 2 {
		t.Fatalf("open connections = %d, want 2", got)
	}

	// Dropping the dedicated stream must close its old connection and dial a fresh one
	// without disturbing the shared stream.
	close(dropLSDB)
	waitFor(t, func() bool { return rec.count("lldp", StreamSynced) == 2 }, "dedicated stream resync after drop")
	waitFor(t, func() bool { return openConns.Load() == 2 }, "old dedicated conn closed leaving 2 open")
	if got := rec.count("interface", StreamDisconnected); got != 0 {
		t.Fatalf("shared stream disconnected %d times when dedicated stream dropped, want 0", got)
	}
	if got := dials.Load(); got != 3 {
		t.Fatalf("transport dials after dedicated drop = %d, want 3", got)
	}

	// Redial must tear down both the shared connection and the dedicated connection so
	// neither sits on a half-open socket after a silent path failure.
	s.Redial()
	waitFor(t, func() bool {
		return rec.count("interface", StreamSynced) == 2 && rec.count("lldp", StreamSynced) == 3
	}, "both streams resync after Redial")
	waitFor(t, func() bool { return openConns.Load() == 2 }, "2 open conns after Redial")

	cancel()
	<-done
	_ = s.Close()
	waitFor(t, func() bool { return openConns.Load() == 0 }, "all connections closed on shutdown")
}

func TestSession_DedicatedStream_SilenceTimeout_ResubscribesOnlySilentStream(t *testing.T) {
	srv := gnmitest.New(t)
	var lsdbCalls atomic.Int32
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		first := req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName()
		if first == "lldp" {
			lsdbCalls.Add(1)
			_ = send(gnmitest.Sync())
			<-ctx.Done() // stay silent after sync without closing TCP
			return nil
		}
		_ = send(gnmitest.Sync())
		tk := time.NewTicker(20 * time.Millisecond)
		defer tk.Stop()
		for {
			select {
			case <-ctx.Done():
				return nil
			case now := <-tk.C:
				if err := send(octets("Management1", uint64(now.UnixNano()), now.UnixNano())); err != nil {
					return nil
				}
			}
		}
	}

	cfg := testConfig(srv)
	cfg.TCPKeepalive = net.KeepAliveConfig{Enable: true, Idle: 60 * time.Second, Interval: 15 * time.Second, Count: 4}
	// DialOptions from gnmitest (bufconn) is appended last and must still win over TCPKeepalive.
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	iface := counterStream()
	lsdb := Stream{
		Name:           "lsdb",
		DedicatedConn:  true,
		SilenceTimeout: 150 * time.Millisecond,
		Subscriptions:  lldpStream().Subscriptions,
	}

	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{iface, lsdb}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool {
		return rec.count("interface", StreamSynced) == 1 && rec.count("lsdb", StreamSynced) >= 2
	}, "lsdb resubscribes after silence timeout while interface stays synced")

	if got := rec.count("interface", StreamDisconnected); got != 0 {
		t.Fatalf("interface disconnected %d times when lsdb hit SilenceTimeout, want 0", got)
	}
	if got := lsdbCalls.Load(); got < 2 {
		t.Fatalf("lsdb Subscribe calls = %d, want >= 2", got)
	}
	if err := rec.firstErr("lsdb"); err == nil || !strings.Contains(err.Error(), "stream silent for 150ms, resubscribing") {
		t.Fatalf("lsdb disconnect err = %v, want silence timeout message", err)
	}
}

func TestSession_SilenceTimeout_ActiveRawStreamDoesNotDisconnect(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(gnmitest.Sync())
		tk := time.NewTicker(25 * time.Millisecond)
		defer tk.Stop()
		for i := uint64(1); ; i++ {
			select {
			case <-ctx.Done():
				return nil
			case now := <-tk.C:
				if err := send(octets("Management1", i, now.UnixNano())); err != nil {
					return nil
				}
			}
		}
	}
	s, err := Dial(testConfig(srv))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	st := counterStream()
	st.SilenceTimeout = 120 * time.Millisecond
	rr := &rawRecorder{
		recorder: newRecorder(),
		handle:   func(_ string, raw []byte) bool { return len(raw) > 10 },
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{st}, rr); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool { return rr.count("interface", StreamSynced) == 1 }, "raw stream synced")
	time.Sleep(300 * time.Millisecond)
	if got := rr.count("interface", StreamDisconnected); got != 0 {
		t.Fatalf("active raw stream disconnected %d times, want 0", got)
	}
}

func TestDial_tcpKeepalive_connectsOverRealTCP(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := gnmitest.Listen(ln)
	t.Cleanup(func() { srv.Stop(); _ = ln.Close() })

	s, err := Dial(Config{
		Name:         "tcp-ka",
		Address:      ln.Addr().String(),
		Username:     "u",
		Password:     "p",
		Encoding:     gnmipb.Encoding_JSON_IETF,
		TCPKeepalive: net.KeepAliveConfig{Enable: true, Idle: 60 * time.Second, Interval: 15 * time.Second, Count: 4},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	if _, err := s.Capabilities(context.Background()); err != nil {
		t.Fatalf("Capabilities over TCP with TCPKeepalive failed: %v", err)
	}
}

func TestDial_tcpKeepalive_disableTurnsOffOSKeepalive(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := gnmitest.Listen(ln)
	t.Cleanup(func() { srv.Stop(); _ = ln.Close() })

	soKeepalive := func(t *testing.T, d *net.Dialer) int {
		t.Helper()
		conn, err := d.DialContext(context.Background(), "tcp", ln.Addr().String())
		if err != nil {
			t.Fatalf("DialContext: %v", err)
		}
		defer func() { _ = conn.Close() }()
		tc, ok := conn.(*net.TCPConn)
		if !ok {
			t.Fatalf("conn type = %T, want *net.TCPConn", conn)
		}
		raw, err := tc.SyscallConn()
		if err != nil {
			t.Fatalf("SyscallConn: %v", err)
		}
		var val int
		var sockErr error
		if err := raw.Control(func(fd uintptr) {
			val, sockErr = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_KEEPALIVE)
		}); err != nil {
			t.Fatalf("Control: %v", err)
		}
		if sockErr != nil {
			t.Fatalf("GetsockoptInt(SO_KEEPALIVE): %v", sockErr)
		}
		return val
	}

	// Enabled sets KeepAliveConfig.Enable and enables SO_KEEPALIVE on the socket.
	enabledCfg := Config{TCPKeepalive: net.KeepAliveConfig{Enable: true, Idle: 60 * time.Second, Interval: 15 * time.Second, Count: 4}}
	enabledDialer := tcpKeepaliveDialer(enabledCfg)
	if enabledDialer == nil {
		t.Fatal("enabled tcpKeepaliveDialer = nil, want non-nil dialer")
	}
	if got := soKeepalive(t, enabledDialer); got == 0 {
		t.Fatalf("enabled SO_KEEPALIVE = %d, want non-zero", got)
	}

	// Explicitly disabled uses KeepAlive: -1 (even if TCPKeepalive.Enable is also true)
	// and leaves SO_KEEPALIVE disabled on the socket instead of falling back to Go's 15s default.
	disabledCfg := Config{
		Name:                "tcp-ka-off",
		Address:             ln.Addr().String(),
		Username:            "u",
		Password:            "p",
		Encoding:            gnmipb.Encoding_JSON_IETF,
		TCPKeepalive:        net.KeepAliveConfig{Enable: true, Idle: 60 * time.Second, Interval: 15 * time.Second, Count: 4},
		DisableTCPKeepalive: true,
	}
	disabledDialer := tcpKeepaliveDialer(disabledCfg)
	if disabledDialer == nil || disabledDialer.KeepAlive >= 0 || disabledDialer.KeepAliveConfig.Enable {
		t.Fatalf("disabled tcpKeepaliveDialer = %+v, want KeepAlive < 0 and KeepAliveConfig.Enable=false", disabledDialer)
	}
	if got := soKeepalive(t, disabledDialer); got != 0 {
		t.Fatalf("disabled SO_KEEPALIVE = %d, want 0", got)
	}

	s, err := Dial(disabledCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if !s.TCPKeepaliveDisabled() {
		t.Fatal("TCPKeepaliveDisabled() = false, want true")
	}
	if _, err := s.Capabilities(context.Background()); err != nil {
		t.Fatalf("Capabilities over TCP with DisableTCPKeepalive failed: %v", err)
	}

	// Unset defers to gRPC's default dialer.
	if got := tcpKeepaliveDialer(Config{}); got != nil {
		t.Fatalf("unset tcpKeepaliveDialer = %+v, want nil", got)
	}
}

func TestRun_streamPrefilterOverridesConfigPrefilter(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, _ *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		_ = send(octets("Ethernet1", 1, 10))
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	var cfgCalls, streamCalls, skipCalls atomic.Int32
	cfg := testConfig(srv)
	cfg.Prefilter = func(dst, _ []byte) ([]byte, bool) { cfgCalls.Add(1); return dst, false }
	s, err := Dial(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	stOverride := counterStream()
	stOverride.Name = "interface"
	stOverride.Prefilter = func(dst, _ []byte) ([]byte, bool) { streamCalls.Add(1); return dst, false }

	stFallback := counterStream()
	stFallback.Name = "qos"

	stSkipped := counterStream()
	stSkipped.Name = "lldp"
	stSkipped.SkipPrefilter = true
	stSkipped.Prefilter = func(dst, _ []byte) ([]byte, bool) { skipCalls.Add(1); return dst, false }

	rec := newRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx, []Stream{stOverride, stFallback, stSkipped}, rec); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	waitFor(t, func() bool {
		return rec.count("interface", StreamSynced) == 1 &&
			rec.count("qos", StreamSynced) == 1 &&
			rec.count("lldp", StreamSynced) == 1
	}, "all three streams synced")

	if streamCalls.Load() == 0 {
		t.Fatalf("stream-specific Prefilter was not called")
	}
	if cfgCalls.Load() == 0 {
		t.Fatalf("fallback Config.Prefilter was not called on qos stream")
	}
	if skipCalls.Load() != 0 {
		t.Fatalf("SkipPrefilter stream invoked Stream.Prefilter %d times, want 0", skipCalls.Load())
	}
}
