// Package engine wires everything together: one gNMI session per device with the
// streams its platform adapter asks for, normalization into the state store, the
// staleness ticker, and counters for NetStateX's own observability.
package engine

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"reflect"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/grpc"

	"github.com/hervehildenbrand/netstatex/internal/config"
	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// StreamStats are per-domain ingest counters.
type StreamStats struct {
	Updates      uint64
	Unmapped     uint64
	Prefiltered  uint64
	DecodeErrors uint64
}

// Stats are the engine's own counters.
type Stats struct {
	Updates      uint64 // SubscribeResponses received
	DecodeErrors uint64
	Unmapped     uint64 // updates on paths NetStateX does not model
	// Prefiltered is the part of Unmapped dropped before decoding (semantic.DropUnmodelled).
	Prefiltered uint64
	Reconnects  uint64 // stream disconnections (each one schedules a reconnect)
	// ReconnectsByDevice splits Reconnects by configured device; a reloaded device starts at 0.
	ReconnectsByDevice map[string]uint64
	// ByStream splits Updates, Unmapped, Prefiltered, and DecodeErrors by domain name.
	ByStream map[string]StreamStats
}

type streamCounters struct {
	updates, unmapped, prefiltered, decodeErrors atomic.Uint64
}

var (
	streamDomains     = semantic.AllDomains()
	streamDomainIndex = func() map[semantic.Domain]int {
		m := make(map[semantic.Domain]int, len(streamDomains))
		for i, d := range streamDomains {
			m[d] = i
		}
		return m
	}()
)

// Option customises an Engine (used by tests and the CLI).
type Option func(*Engine)

// WithDialOptions appends gRPC dial options to every device session.
func WithDialOptions(opts []grpc.DialOption) Option { return func(e *Engine) { e.dialOpts = opts } }

// WithDeviceDialOptions appends gRPC dial options to one device's session only
// (tests use it to give a single device an in-memory dialer).
func WithDeviceDialOptions(device string, opts []grpc.DialOption) Option {
	return func(e *Engine) {
		if e.deviceDialOpts == nil {
			e.deviceDialOpts = map[string][]grpc.DialOption{}
		}
		e.deviceDialOpts[device] = opts
	}
}

// WithTickInterval sets the staleness/aging sweep period (default 1 s).
func WithTickInterval(d time.Duration) Option { return func(e *Engine) { e.tick = d } }

// WithSampleSpread staggers the devices' sampled streams over d, or over their
// own sample interval when that is shorter. A device samples on a clock that
// starts at the Subscribe, so streams subscribed together deliver together for
// as long as they stay up: with hundreds of devices, a burst every interval that
// starves the API. Interface and ON_CHANGE streams follow WithStartupStagger.
func WithSampleSpread(d time.Duration) Option { return func(e *Engine) { e.spread = d } }

// WithStartupStagger paces initial stream subscriptions: deviceSpread spreads
// devices' primary interface streams (and base offsets) across n starting
// devices, and streamStep spaces sibling ON_CHANGE streams after interface;
// 0 disables either knob independently.
func WithStartupStagger(deviceSpread, streamStep time.Duration) Option {
	return func(e *Engine) {
		e.deviceSpread = deviceSpread
		e.streamStep = streamStep
	}
}

// Engine runs all configured devices.
type Engine struct {
	cfg            *config.Config
	log            *slog.Logger
	store          *state.Store
	dialOpts       []grpc.DialOption
	deviceDialOpts map[string][]grpc.DialOption
	tick           time.Duration
	spread         time.Duration    // see WithSampleSpread; 0 = off
	deviceSpread   time.Duration    // see WithStartupStagger; 0 = off
	streamStep     time.Duration    // see WithStartupStagger; 0 = off
	now            func() time.Time // nil defaults to time.Now

	reloadMu sync.Mutex
	mu       sync.Mutex
	devices  map[string]*runner
	runCtx   context.Context // set by Run; nil until then

	decodeErrLogMu sync.Mutex
	decodeErrLast  map[decodeErrKey]decodeErrState

	updates, decodeErrors, unmapped, prefiltered, reconnects atomic.Uint64
	// byStream holds fixed-size lock-free counters indexed by streamDomainIndex.
	byStream []streamCounters
}

const decodeErrLogInterval = 5 * time.Minute

type decodeErrKey struct {
	device string
	stream string
}

type decodeErrState struct {
	last       time.Time
	suppressed int // errors counted since last, not logged
}

type runner struct {
	cfg     config.DeviceConfig
	opts    platform.Options
	adapter platform.Adapter
	session *gnmi.Session
	streams []gnmi.Stream
	cancel  context.CancelFunc // nil until started
	done    chan struct{}
	// heard is when the interface stream last connected or delivered a
	// response (unix ns); the tick redials a connection silent for too long.
	heard atomic.Int64
	// redialLimit is redialAfter * effective interface stale threshold for this device.
	redialLimit time.Duration
	// reconnects counts this device's stream disconnections.
	reconnects atomic.Uint64
}

// redialAfter × stale_after of interface-stream silence on a connected stream
// means the path died without an error (power loss, RE switchover, a firewall
// dropping the flow): the connection is replaced. Above 1 × so the interface
// domain alone goes STALE first; HTTP/2 keepalive stays off.
const redialAfter = 3

// New validates platforms, prepares sessions and registers devices in the store.
func New(cfg *config.Config, sink state.Sink, log *slog.Logger, opts ...Option) (*Engine, error) {
	if log == nil {
		log = slog.Default()
	}
	e := &Engine{
		cfg:          cfg,
		log:          log,
		tick:         time.Second,
		deviceSpread: time.Duration(cfg.Telemetry.StartupStagger.DeviceSpread),
		streamStep:   time.Duration(cfg.Telemetry.StartupStagger.StreamStep),
		devices:      map[string]*runner{},
		byStream:     make([]streamCounters, len(streamDomains)),
	}
	for _, o := range opts {
		o(e)
	}
	e.store = state.New(state.Options{
		StaleAfter:           cfg.Telemetry.StaleAfter,
		InterfaceInterval:    cfg.Telemetry.InterfaceSampleInterval,
		LLDPInterval:         cfg.Telemetry.LLDPSampleInterval,
		LLDPRemovedRetention: cfg.Telemetry.LLDPRemovedRetention,
		LateAfter:            time.Duration(cfg.Telemetry.LateAfter),
	}, sink)
	for _, d := range cfg.Devices {
		r, err := e.prepare(d, e.platformOptions(d, cfg.Telemetry.Domains))
		if err != nil {
			for _, prev := range e.devices {
				_ = prev.session.Close()
			}
			return nil, fmt.Errorf("device %q: %w", d.Name, err)
		}
		e.register(r)
	}
	return e, nil
}

// platformOptions resolves d's effective platform.Options using the engine's
// startup telemetry intervals plus globalDomains (initial or reloaded).
func (e *Engine) platformOptions(d config.DeviceConfig, globalDomains map[string]config.DomainConfig) platform.Options {
	eff := config.Config{Telemetry: e.cfg.Telemetry}
	eff.Telemetry.Domains = globalDomains
	return eff.PlatformOptions(d)
}

// prepare builds a runner without side effects on the store: adapter lookup,
// TLS material, and a lazy gRPC client.
func (e *Engine) prepare(d config.DeviceConfig, opts platform.Options) (*runner, error) {
	adapter, ok := platform.Lookup(d.Platform)
	if !ok {
		return nil, fmt.Errorf("unknown platform %q", d.Platform)
	}
	tlsCfg, err := tlsConfig(d.TLS)
	if err != nil {
		return nil, err
	}
	var tcpKeepalive net.KeepAliveConfig
	var disableTCPKeepalive bool
	if k := e.cfg.Telemetry.TCPKeepalive; k.Enabled != nil {
		if *k.Enabled {
			tcpKeepalive = net.KeepAliveConfig{
				Enable:   true,
				Idle:     k.Idle,
				Interval: k.Interval,
				Count:    k.Count,
			}
		} else {
			disableTCPKeepalive = true
		}
	}
	session, err := gnmi.Dial(gnmi.Config{
		Name: d.Name, Address: d.Target(), Username: d.Auth.Username, Password: d.Auth.Password(),
		TLS: tlsCfg, Encoding: encoding(d.Encoding), Nudge: time.Duration(d.Nudge),
		TCPKeepalive:        tcpKeepalive,
		DisableTCPKeepalive: disableTCPKeepalive,
		DialOptions:         append(append([]grpc.DialOption{}, e.dialOpts...), e.deviceDialOpts[d.Name]...),
		Prefilter:           e.prefilter,
	})
	if err != nil {
		return nil, err
	}
	streams := adapter.Streams(opts)
	for i := range streams {
		dom := semantic.Domain(streams[i].Name)
		// Run wire prefiltering only on streams whose subtrees DropUnmodelled filters;
		// other streams skip wire scanning completely.
		skip := !semantic.HasPrefilter(dom)
		streams[i].SkipPrefilter = skip
		if !skip {
			streams[i].Prefilter = e.streamPrefilter(dom)
		}
	}
	return &runner{cfg: d, opts: opts, adapter: adapter, session: session, streams: streams}, nil
}

// streamSampleInterval returns the effective sample interval for s: the primary
// subscription's SampleInterval (index 0: counters on interface, neighbors on
// LLDP) when sampled, falling back to any configured per-domain override when
// the primary subscription is ON_CHANGE.
func streamSampleInterval(s gnmi.Stream, opts platform.Options) time.Duration {
	if len(s.Subscriptions) > 0 && s.Subscriptions[0].GetSampleInterval() > 0 {
		return time.Duration(s.Subscriptions[0].GetSampleInterval())
	}
	if ds, ok := opts.Domains[semantic.Domain(s.Name)]; ok && ds.SampleInterval > 0 {
		return ds.SampleInterval
	}
	return 0
}

// sampledStreamInterval returns the primary subscription's SampleInterval only
// when it actually subscribes in SAMPLE mode (0 for ON_CHANGE streams).
func sampledStreamInterval(s gnmi.Stream) time.Duration {
	if len(s.Subscriptions) > 0 && s.Subscriptions[0].GetMode() == gnmipb.SubscriptionMode_SAMPLE {
		return time.Duration(s.Subscriptions[0].GetSampleInterval())
	}
	return 0
}

// register puts a prepared runner in the store and the device map. Caller holds e.mu or is New.
func (e *Engine) register(r *runner) {
	d, adapter := r.cfg, r.adapter
	domains := make([]semantic.Domain, len(r.streams))
	var ifInterval, lldpInterval, bgpInterval, ntpInterval, qosInterval, pipelineInterval time.Duration
	for i, s := range r.streams {
		dom := semantic.Domain(s.Name)
		domains[i] = dom // one stream per domain, named after it
		switch dom {
		case semantic.DomainInterface:
			ifInterval = streamSampleInterval(s, r.opts)
		case semantic.DomainLLDP:
			lldpInterval = streamSampleInterval(s, r.opts)
		case semantic.DomainBGP:
			bgpInterval = sampledStreamInterval(s)
		case semantic.DomainNTP:
			ntpInterval = sampledStreamInterval(s)
		case semantic.DomainQoS:
			qosInterval = streamSampleInterval(s, r.opts)
		case semantic.DomainPipeline:
			pipelineInterval = streamSampleInterval(s, r.opts)
		}
	}
	staleAfter := e.cfg.Telemetry.StaleAfter
	if ifInterval >= staleAfter && 2*ifInterval > staleAfter {
		staleAfter = 2 * ifInterval
	}
	r.redialLimit = redialAfter * staleAfter
	var maxEntities map[semantic.Domain]int
	var dropsOnlyStore, storeAllComponents bool
	for dom, ds := range r.opts.Domains {
		if ds.MaxEntities != nil && *ds.MaxEntities > 0 {
			if maxEntities == nil {
				maxEntities = map[semantic.Domain]int{}
			}
			maxEntities[dom] = *ds.MaxEntities
		}
		if dom == semantic.DomainQoS && ds.DropsOnlyStore != nil {
			dropsOnlyStore = *ds.DropsOnlyStore
		}
		if dom == semantic.DomainHardware && ds.StoreAllComponents != nil {
			storeAllComponents = *ds.StoreAllComponents
		}
	}
	e.store.AddDevice(state.Device{
		Name: d.Name, Platform: d.Platform, Address: d.Target(), Capacity: adapter.Capacity,
		PerInterfaceStaleness: adapter.PerInterfaceStaleness(), NoPortCounters: adapter.NoPortCounters(), LLDPAging: adapter.LLDPAging(),
		CounterMaxGap: adapter.CounterMaxGap(), TransceiverPort: adapter.TransceiverPort,
		Domains: domains, InterfaceInterval: ifInterval, LLDPInterval: lldpInterval, BGPInterval: bgpInterval, NTPInterval: ntpInterval, QoSInterval: qosInterval, PipelineInterval: pipelineInterval,
		MaxEntities: maxEntities, DropsOnlyStore: dropsOnlyStore, StoreAllComponents: storeAllComponents,
	})
	e.devices[d.Name] = r
}

// computeStreamStartDelays returns the initial StartDelay for each stream of
// the i-th of n concurrently starting devices. The primary interface stream
// starts at deviceBase so it opens and authenticates the connection first;
// other ON_CHANGE streams step by +streamStep; sampled streams preserve
// sampleSpread pacing floored at deviceBase + streamStep.
func computeStreamStartDelays(streams []gnmi.Stream, opts platform.Options, i, n int, sampleSpread, deviceSpread, streamStep time.Duration) []time.Duration {
	delays := make([]time.Duration, len(streams))
	if len(streams) == 0 {
		return delays
	}
	if deviceSpread < 0 {
		deviceSpread = 0
	}
	if streamStep < 0 {
		streamStep = 0
	}
	if sampleSpread < 0 {
		sampleSpread = 0
	}
	var deviceBase time.Duration
	if n > 1 && deviceSpread > 0 {
		deviceBase = deviceSpread * time.Duration(i) / time.Duration(n)
	}
	sampledFloor := deviceBase + streamStep
	onChangeOrdinal := 0
	for j, s := range streams {
		if s.Name == string(semantic.DomainInterface) {
			delays[j] = deviceBase
			continue
		}
		interval := streamSampleInterval(s, opts)
		if interval == 0 {
			onChangeOrdinal++
			delays[j] = deviceBase + streamStep*time.Duration(onChangeOrdinal)
			continue
		}
		var d time.Duration
		if n > 1 {
			window := min(sampleSpread, interval)
			d = window * time.Duration(i) / time.Duration(n)
		}
		if d < sampledFloor {
			d = sampledFloor
		}
		delays[j] = d
	}
	return delays
}

// start streams from r, the i-th of n devices starting together, until its own
// cancel or the engine context ends. Caller holds e.mu.
func (e *Engine) start(r *runner, i, n int) {
	ctx, cancel := context.WithCancel(e.runCtx)
	r.cancel, r.done = cancel, make(chan struct{})
	streams := slices.Clone(r.streams)
	delays := computeStreamStartDelays(streams, r.opts, i, n, e.spread, e.deviceSpread, e.streamStep)
	for j := range streams {
		streams[j].StartDelay = delays[j]
	}
	go func() {
		defer close(r.done)
		r.session.Run(ctx, streams, &handler{e: e, dev: r.cfg.Name, pseudo: r.adapter.PseudoInterface, heard: &r.heard, reconnects: &r.reconnects})
	}()
}

// stop ends r's streams, waits for them, and closes its connection.
func (e *Engine) stop(r *runner) {
	if r.cancel != nil {
		r.cancel()
		<-r.done
	}
	_ = r.session.Close()
}

func encoding(name string) gnmipb.Encoding {
	switch name {
	case "json":
		return gnmipb.Encoding_JSON
	case "proto":
		return gnmipb.Encoding_PROTO
	}
	return gnmipb.Encoding_JSON_IETF
}

// Store exposes current state to the APIs.
func (e *Engine) Store() *state.Store { return e.store }

// Intervals returns the configured interface and LLDP sample intervals.
func (e *Engine) Intervals() (time.Duration, time.Duration) {
	return e.cfg.Telemetry.InterfaceSampleInterval, e.cfg.Telemetry.LLDPSampleInterval
}

// Stats returns the engine counters.
func (e *Engine) Stats() Stats {
	e.mu.Lock()
	by := make(map[string]uint64, len(e.devices))
	for name, r := range e.devices {
		by[name] = r.reconnects.Load()
	}
	e.mu.Unlock()
	var byStream map[string]StreamStats
	for i, dom := range streamDomains {
		if i >= len(e.byStream) {
			break
		}
		sc := &e.byStream[i]
		// Read prefiltered before unmapped so no snapshot shows prefiltered > unmapped.
		pf := sc.prefiltered.Load()
		un := sc.unmapped.Load()
		up := sc.updates.Load()
		de := sc.decodeErrors.Load()
		if up == 0 && un == 0 && pf == 0 && de == 0 {
			continue
		}
		if byStream == nil {
			byStream = make(map[string]StreamStats)
		}
		byStream[string(dom)] = StreamStats{
			Updates:      up,
			Unmapped:     un,
			Prefiltered:  pf,
			DecodeErrors: de,
		}
	}
	prefiltered := e.prefiltered.Load() // read before unmapped, which contains it: no snapshot shows more prefiltered than unmapped
	return Stats{Updates: e.updates.Load(), DecodeErrors: e.decodeErrors.Load(), Unmapped: e.unmapped.Load(), Prefiltered: prefiltered,
		Reconnects: e.reconnects.Load(), ReconnectsByDevice: by, ByStream: byStream}
}

func (e *Engine) streamCounter(dom semantic.Domain) *streamCounters {
	if i, ok := streamDomainIndex[dom]; ok && i < len(e.byStream) {
		return &e.byStream[i]
	}
	return nil
}

// prefilter is every device session's gnmi.Config.Prefilter: unmodelled counter
// leaves leave the message before it is decoded, and stay counted as unmapped.
func (e *Engine) prefilter(dst, msg []byte) ([]byte, bool) {
	return e.prefilterInto(nil, dst, msg)
}

func (e *Engine) streamPrefilter(dom semantic.Domain) func(dst, msg []byte) ([]byte, bool) {
	sc := e.streamCounter(dom)
	if sc == nil {
		return e.prefilter
	}
	return func(dst, msg []byte) ([]byte, bool) {
		return e.prefilterInto(sc, dst, msg)
	}
}

func (e *Engine) prefilterInto(sc *streamCounters, dst, msg []byte) ([]byte, bool) {
	out, dropped := semantic.DropUnmodelled(dst, msg)
	if dropped > 0 {
		e.unmapped.Add(uint64(dropped))
		e.prefiltered.Add(uint64(dropped))
		if sc != nil {
			sc.unmapped.Add(uint64(dropped))
			sc.prefiltered.Add(uint64(dropped))
		}
	}
	return out, dropped > 0
}

// Session returns the gNMI session of a device (diagnostic commands).
func (e *Engine) Session(name string) (*gnmi.Session, platform.Adapter, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	r, ok := e.devices[name]
	if !ok {
		return nil, nil, false
	}
	return r.session, r.adapter, true
}

// DeviceStreams returns a copy of the configured gNMI streams for a device.
func (e *Engine) DeviceStreams(name string) ([]gnmi.Stream, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	r, ok := e.devices[name]
	if !ok {
		return nil, false
	}
	out := make([]gnmi.Stream, len(r.streams))
	copy(out, r.streams)
	return out, true
}

// Run streams from every device until ctx is cancelled, then closes the sessions.
func (e *Engine) Run(ctx context.Context) {
	e.mu.Lock()
	e.runCtx = ctx
	i := 0
	for _, r := range e.devices {
		e.start(r, i, len(e.devices))
		i++
	}
	e.mu.Unlock()
	ticker := time.NewTicker(e.tick)
	defer ticker.Stop()
	for {
		select {
		case now := <-ticker.C:
			// Store.RemoveDevice serializes with Tick via dev.mu/dev.removed and
			// dev.pubMu, so e.mu only needs to guard redialSilent.
			e.store.Tick(now)
			e.mu.Lock()
			e.redialSilent(now)
			e.mu.Unlock()
		case <-ctx.Done():
			e.mu.Lock()
			for _, r := range e.devices {
				e.stop(r)
			}
			e.mu.Unlock()
			return
		}
	}
}

// redialSilent replaces the connection of every device whose interface stream
// is still connected but has been silent for redialAfter × effective stale_after.
// Caller holds e.mu.
func (e *Engine) redialSilent(now time.Time) {
	defaultLimit := redialAfter * e.cfg.Telemetry.StaleAfter
	for name, r := range e.devices {
		limit := r.redialLimit
		if limit <= 0 {
			limit = defaultLimit
		}
		heard := r.heard.Load()
		if heard == 0 || now.Sub(time.Unix(0, heard)) <= limit {
			continue
		}
		if !e.store.DomainConnected(name, semantic.DomainInterface) {
			continue
		}
		// CAS guards against a concurrent OnState(StreamConnected) or OnResponse
		// updating r.heard between the load above and DomainConnected returning true.
		if !r.heard.CompareAndSwap(heard, now.UnixNano()) {
			continue
		}
		e.log.Warn("gnmi connection silent, redialling", "event", "gnmi_redial", "device", name, "silent_for", limit)
		r.session.Redial()
	}
}

// ReloadResult says what a reload did, by device name, sorted.
type ReloadResult struct {
	Added, Removed, Changed []string
	// Ignored names configuration sections that differ but need a restart.
	Ignored []string
}

func telemetryNeedsRestart(a, b config.TelemetryConfig) bool {
	return a.InterfaceSampleInterval != b.InterfaceSampleInterval ||
		a.LLDPSampleInterval != b.LLDPSampleInterval ||
		a.BGPSampleInterval != b.BGPSampleInterval ||
		a.StaleAfter != b.StaleAfter ||
		a.LLDPRemovedRetention != b.LLDPRemovedRetention ||
		a.LateAfter != b.LateAfter ||
		a.Encoding != b.Encoding ||
		!reflect.DeepEqual(a.TCPKeepalive, b.TCPKeepalive) ||
		a.StartupStagger != b.StartupStagger
}

// Reload applies a new device list and telemetry.domains overrides. Unchanged
// entries are left alone; new ones start; missing ones stop and leave the
// store; changed ones restart with fresh state. Every new runner is prepared
// before anything is touched, so one bad entry leaves the running set as it
// was. Once Run has returned there is no shutdown loop left to close anything
// a reload might start, so a reload after that point is rejected untouched
// rather than leaking connections.
func (e *Engine) Reload(cfg *config.Config) (ReloadResult, error) {
	e.reloadMu.Lock()
	defer e.reloadMu.Unlock()

	type pendingDevice struct {
		cfg  config.DeviceConfig
		opts platform.Options
	}

	e.mu.Lock()
	if e.runCtx != nil && e.runCtx.Err() != nil {
		e.mu.Unlock()
		return ReloadResult{}, fmt.Errorf("engine is stopping")
	}
	var res ReloadResult
	if telemetryNeedsRestart(cfg.Telemetry, e.cfg.Telemetry) {
		res.Ignored = append(res.Ignored, "telemetry")
	}
	if !reflect.DeepEqual(cfg.Server, e.cfg.Server) {
		res.Ignored = append(res.Ignored, "server")
	}
	if cfg.API != e.cfg.API {
		res.Ignored = append(res.Ignored, "api")
	}
	if cfg.Logging != e.cfg.Logging {
		res.Ignored = append(res.Ignored, "logging")
	}
	want := make(map[string]bool, len(cfg.Devices))
	var toPrepare []pendingDevice
	for _, d := range cfg.Devices {
		want[d.Name] = true
		opts := e.platformOptions(d, cfg.Telemetry.Domains)
		if cur, ok := e.devices[d.Name]; ok && reflect.DeepEqual(cur.cfg, d) && reflect.DeepEqual(cur.opts, opts) {
			continue
		}
		toPrepare = append(toPrepare, pendingDevice{cfg: d, opts: opts})
	}
	e.mu.Unlock()

	// Prepare sessions (disk TLS reads, gRPC client setup) outside e.mu so Tick,
	// Stats, and other engine readers are never blocked by reload I/O.
	fresh := make([]*runner, 0, len(toPrepare))
	for _, p := range toPrepare {
		r, err := e.prepare(p.cfg, p.opts)
		if err != nil {
			for _, f := range fresh {
				_ = f.session.Close()
			}
			return ReloadResult{}, fmt.Errorf("device %q: %w", p.cfg.Name, err)
		}
		fresh = append(fresh, r)
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.runCtx != nil && e.runCtx.Err() != nil {
		for _, f := range fresh {
			_ = f.session.Close()
		}
		return ReloadResult{}, fmt.Errorf("engine is stopping")
	}
	for name, cur := range e.devices {
		if !want[name] {
			e.stop(cur)
			delete(e.devices, name)
			e.clearDecodeErrLog(name)
			e.store.RemoveDevice(name, time.Now())
			res.Removed = append(res.Removed, name)
		}
	}
	for i, r := range fresh {
		if cur, ok := e.devices[r.cfg.Name]; ok {
			e.stop(cur)
			e.clearDecodeErrLog(r.cfg.Name)
			e.store.RemoveDevice(r.cfg.Name, time.Now())
			res.Changed = append(res.Changed, r.cfg.Name)
		} else {
			res.Added = append(res.Added, r.cfg.Name)
		}
		e.register(r)
		if e.runCtx != nil {
			e.start(r, i, len(fresh))
		}
	}
	sort.Strings(res.Added)
	sort.Strings(res.Removed)
	sort.Strings(res.Changed)
	return res, nil
}

type handler struct {
	e          *Engine
	dev        string
	pseudo     func(string) bool // the adapter's internal-device names, dropped before the store
	heard      *atomic.Int64
	reconnects *atomic.Uint64 // this device's share of Engine.reconnects
}

func (h *handler) OnState(device, stream string, st gnmi.StreamState, err error) {
	now := time.Now()
	if st == gnmi.StreamConnected && stream == string(semantic.DomainInterface) {
		h.heard.Store(now.UnixNano()) // before the store says connected
	}
	h.e.store.SetStream(device, semantic.Domain(stream), st, err, now)
	log := h.e.log.With("device", device, "stream", stream)
	switch st {
	case gnmi.StreamDisconnected:
		h.e.reconnects.Add(1)
		h.reconnects.Add(1)
		log.Warn("gnmi stream disconnected", "event", "gnmi_disconnect", "error", err)
	case gnmi.StreamSynced:
		log.Info("gnmi stream synced", "event", "gnmi_sync")
	default:
		log.Debug("gnmi stream state", "event", "gnmi_"+st.String())
	}
}

func (h *handler) OnRawResponse(device, stream string, raw []byte, recv time.Time) bool {
	if stream != string(semantic.DomainInterface) {
		return false
	}
	buf := obsPool.Get().(*[]semantic.Observation)
	r, prefiltered, handled := semantic.DecodeCounterWireInto((*buf)[:0], device, raw, recv)
	if !handled {
		*buf = (*buf)[:0]
		obsPool.Put(buf)
		return false
	}
	sc := h.e.streamCounter(semantic.Domain(stream))
	h.heard.Store(recv.UnixNano())
	h.e.updates.Add(1)
	if sc != nil {
		sc.updates.Add(1)
	}
	if prefiltered > 0 {
		// Add to unmapped before prefiltered so Engine.Stats()'s lock-free
		// snapshot never observes Prefiltered > Unmapped.
		h.e.unmapped.Add(uint64(prefiltered))
		h.e.prefiltered.Add(uint64(prefiltered))
		if sc != nil {
			sc.unmapped.Add(uint64(prefiltered))
			sc.prefiltered.Add(uint64(prefiltered))
		}
	}
	h.applyResult(device, stream, sc, buf, r)
	return true
}

func (h *handler) OnResponse(device, stream string, resp *gnmipb.SubscribeResponse, recv time.Time) {
	if stream == string(semantic.DomainInterface) {
		h.heard.Store(recv.UnixNano())
	}
	buf := obsPool.Get().(*[]semantic.Observation)
	dom := semantic.Domain(stream)
	r := semantic.NormalizeStreamInto((*buf)[:0], device, dom, resp, recv)
	sc := h.e.streamCounter(dom)
	h.e.updates.Add(1)
	if sc != nil {
		sc.updates.Add(1)
	}
	h.applyResult(device, stream, sc, buf, r)
}

func pseudoFilteredDomain(d semantic.Domain) bool {
	return d == semantic.DomainInterface || d == semantic.DomainQoS || d == semantic.DomainLLDP
}

func (e *Engine) logDecodeErrors(device, stream string, count int, detail semantic.DecodeErrorDetail) {
	now := time.Now()
	if e.now != nil {
		now = e.now()
	}
	key := decodeErrKey{device: device, stream: stream}
	e.decodeErrLogMu.Lock()
	if e.decodeErrLast == nil {
		e.decodeErrLast = map[decodeErrKey]decodeErrState{}
	}
	st, seen := e.decodeErrLast[key]
	if seen && now.Sub(st.last) < decodeErrLogInterval {
		st.suppressed += count
		e.decodeErrLast[key] = st
		e.decodeErrLogMu.Unlock()
		return
	}
	e.decodeErrLast[key] = decodeErrState{last: now}
	e.decodeErrLogMu.Unlock()
	e.log.Warn("gnmi decode errors", "event", "gnmi_decode_error", "device", device, "stream", stream, "count", count,
		"suppressed", st.suppressed, "field", string(detail.Field), "value_type", detail.ValueType, "reason", detail.Reason)
}

func (e *Engine) clearDecodeErrLog(device string) {
	e.decodeErrLogMu.Lock()
	for k := range e.decodeErrLast {
		if k.device == device {
			delete(e.decodeErrLast, k)
		}
	}
	e.decodeErrLogMu.Unlock()
}

func (h *handler) applyResult(device, stream string, sc *streamCounters, buf *[]semantic.Observation, r semantic.Result) {
	if r.DecodeErrors > 0 {
		h.e.decodeErrors.Add(uint64(r.DecodeErrors))
		if sc != nil {
			sc.decodeErrors.Add(uint64(r.DecodeErrors))
		}
		h.e.logDecodeErrors(device, stream, r.DecodeErrors, r.FirstDecodeErr)
	}
	h.e.unmapped.Add(uint64(r.Unmapped))
	if sc != nil && r.Unmapped > 0 {
		sc.unmapped.Add(uint64(r.Unmapped))
	}
	obs := r.Observations[:0]
	for _, o := range r.Observations {
		if o.Interface == "" || !pseudoFilteredDomain(o.Domain) || !h.pseudo(o.Interface) {
			obs = append(obs, o)
		}
	}
	h.e.store.Apply(obs)
	if cap(r.Observations) <= maxPooledObsCap {
		clear(r.Observations) // the store copies what it keeps; drop the references into resp
		if cap(r.Observations) >= cap(*buf) {
			*buf = r.Observations[:0]
		} else {
			*buf = (*buf)[:0]
		}
		obsPool.Put(buf)
	}
}

// maxPooledObsCap bounds the slice capacity returned to obsPool so a single
// burst notification never pins large backing arrays in sync.Pool.
const maxPooledObsCap = 256

// obsPool recycles the buffer NormalizeInto fills. Allocated per notification,
// that slice was 30 % of every byte the collector allocated with hundreds of devices.
// A new one holds a full counter sample (18 state/counters + 2 ethernet/state/counters = 20 leaves) without growing.
var obsPool = sync.Pool{New: func() any { s := make([]semantic.Observation, 0, 20); return &s }}
