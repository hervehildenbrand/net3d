// Package gnmi is NetStateX's own thin gNMI client: dial, credentials,
// Capabilities, ONCE queries and long-lived Subscribe streams with reconnection.
// Everything above the wire (decoding paths into meaning, rates, state) lives in
// other packages.
package gnmi

import (
	"context"
	"crypto/tls"
	"fmt"
	"math/rand/v2"
	"net"
	"sync"
	"sync/atomic"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding"
	protoenc "google.golang.org/grpc/encoding/proto"
	"google.golang.org/grpc/keepalive"
	"google.golang.org/grpc/metadata"
)

// StreamState is the lifecycle of one Subscribe stream.
type StreamState uint8

const (
	StreamConnecting StreamState = iota
	// StreamConnected: the first response arrived, the device accepted the subscription.
	StreamConnected
	// StreamSynced: sync_response received, the initial state is complete.
	StreamSynced
	// StreamDisconnected: the stream ended (error attached); a reconnect is scheduled.
	StreamDisconnected
)

func (s StreamState) String() string {
	switch s {
	case StreamConnecting:
		return "connecting"
	case StreamConnected:
		return "connected"
	case StreamSynced:
		return "synced"
	case StreamDisconnected:
		return "disconnected"
	}
	return "unknown"
}

// Handler receives everything a session produces. Calls for one stream are
// sequential; different streams call concurrently.
type Handler interface {
	OnState(device, stream string, st StreamState, err error)
	OnResponse(device, stream string, resp *gnmipb.SubscribeResponse, recv time.Time)
}

// RawHandler is optionally implemented by a Handler to decode selected
// SubscribeResponses straight from wire bytes before protobuf unmarshaling.
// When OnRawResponse returns true, the response is fully handled and neither
// Config.Prefilter nor proto.Unmarshal nor Handler.OnResponse runs for it.
// Implementations must return false for sync_response messages so Session
// advances StreamSynced. raw is only valid until OnRawResponse returns.
type RawHandler interface {
	OnRawResponse(device, stream string, raw []byte, recv time.Time) bool
}

// Backoff bounds the reconnect delay: Min doubles per attempt up to Max, with
// jitter in [0.5, 1.0] of the computed delay.
type Backoff struct{ Min, Max time.Duration }

func (b Backoff) delay(attempt int) time.Duration {
	if attempt > 30 {
		attempt = 30
	}
	d := b.Min << attempt
	if d <= 0 || d > b.Max {
		d = b.Max
	}
	return d/2 + time.Duration(rand.Int64N(int64(d/2)+1))
}

// DefaultMaxRecvMsgSize is the default per-message gRPC receive limit (16 MiB),
// giving 4x headroom over grpc-go's 4 MiB default while keeping per-message
// memory bounded.
const DefaultMaxRecvMsgSize = 16 << 20

// Config describes one target.
type Config struct {
	Name     string
	Address  string // host:port, or any gRPC target string
	Username string
	Password string
	TLS      *tls.Config // nil = plaintext
	Encoding gnmipb.Encoding
	// KeepaliveTime enables HTTP/2 pings so a dead path surfaces as a stream error;
	// zero disables them.
	KeepaliveTime time.Duration
	// TCPKeepalive configures OS-level TCP keepalive probes on dialed connections
	// when no custom grpc.WithContextDialer is supplied in DialOptions.
	TCPKeepalive net.KeepAliveConfig
	// DisableTCPKeepalive explicitly disables OS-level TCP keepalive probes
	// (net.Dialer{KeepAlive: -1}) instead of deferring to gRPC/Go's default 15 s
	// keepalive when TCPKeepalive.Enable is false. Takes precedence over TCPKeepalive.
	DisableTCPKeepalive bool
	// Nudge sends an authenticated gNMI Get (encoding PROTO) on this interval
	// while at least one stream is connected, waking Junos MX204 gRPC delivery
	// out of its low-RTT ~2.9 s stalls; zero disables it.
	Nudge time.Duration
	// SyncTimeout bounds the wait for a stream's sync_response after Subscribe.
	// A device that accepts the RPC but never answers (seen on a Junos IS-IS sensor)
	// would otherwise pin the stream in Connecting forever; zero means 90 s.
	SyncTimeout time.Duration
	// MaxRecvMsgSize caps one incoming gRPC message (Capabilities or
	// SubscribeResponse) in bytes; zero uses DefaultMaxRecvMsgSize (16 MiB).
	MaxRecvMsgSize int
	Backoff        Backoff
	// Prefilter, when set, sees the wire bytes of every SubscribeResponse of a
	// STREAM subscription before they are decoded. It returns dst[:0], extended
	// if it wrote a replacement, and whether to decode that instead of msg.
	// It is called from every stream's goroutine at once.
	Prefilter func(dst, msg []byte) (out []byte, use bool)
	// DialOptions are appended last (tests inject an in-memory dialer here).
	DialOptions []grpc.DialOption
}

// Stream is one long-lived Subscribe RPC.
type Stream struct {
	Name          string
	Subscriptions []*gnmipb.Subscription
	UpdatesOnly   bool
	// StartDelay holds the first Subscribe back; reconnects are not delayed.
	StartDelay time.Duration
	// SkipPrefilter disables Config.Prefilter and RawHandler on this stream so
	// non-counter streams decode directly through gRPC's standard proto codec.
	SkipPrefilter bool
	// Prefilter, when non-nil and SkipPrefilter is false, overrides
	// Config.Prefilter for this stream.
	Prefilter func(dst, msg []byte) (out []byte, use bool)
	// DedicatedConn dials a separate gRPC ClientConn for this stream instead of
	// sharing the session's multiplexed connection (Junos jsd throttles heavy
	// ON_CHANGE dumps like IS-IS LSDB ~7x when multiplexed with other streams).
	DedicatedConn bool
	// SilenceTimeout, when positive, forces an isolated cancel and resubscribe
	// of this stream alone if it remains silent for that long after syncing,
	// without calling Session.Redial or disturbing sibling streams.
	SilenceTimeout time.Duration
}

// Session owns one gRPC connection to a device.
type Session struct {
	cfg  Config
	opts []grpc.DialOption

	// streamOpts apply to STREAM subscriptions with Config.Prefilter (non-RawHandler);
	// rawCodec/rawOpts apply to STREAM subscriptions whose Handler implements RawHandler.
	// Once and Capabilities always decode as gRPC does by default.
	streamOpts []grpc.CallOption
	rawCodec   prefilterCodec
	rawOpts    []grpc.CallOption

	mu        sync.Mutex
	conn      *grpc.ClientConn
	client    gnmipb.GNMIClient
	extra     map[*grpc.ClientConn]struct{}
	closed    bool
	connected atomic.Int32
}

func tcpKeepaliveDialer(cfg Config) *net.Dialer {
	if cfg.DisableTCPKeepalive {
		return &net.Dialer{Timeout: 15 * time.Second, KeepAlive: -1}
	}
	if cfg.TCPKeepalive.Enable {
		return &net.Dialer{Timeout: 15 * time.Second, KeepAliveConfig: cfg.TCPKeepalive}
	}
	return nil
}

// Dial prepares the connection (gRPC connects lazily on first use).
func Dial(cfg Config) (*Session, error) {
	if cfg.Backoff.Min <= 0 {
		cfg.Backoff.Min = time.Second
	}
	if cfg.Backoff.Max < cfg.Backoff.Min {
		cfg.Backoff.Max = time.Minute
	}
	if cfg.SyncTimeout <= 0 {
		cfg.SyncTimeout = 90 * time.Second
	}
	if cfg.MaxRecvMsgSize <= 0 {
		cfg.MaxRecvMsgSize = DefaultMaxRecvMsgSize
	}
	var opts []grpc.DialOption
	if cfg.TLS != nil {
		opts = append(opts, grpc.WithTransportCredentials(credentials.NewTLS(cfg.TLS)))
	} else {
		opts = append(opts, grpc.WithTransportCredentials(insecure.NewCredentials()))
	}
	if dialer := tcpKeepaliveDialer(cfg); dialer != nil {
		opts = append(opts, grpc.WithContextDialer(func(ctx context.Context, addr string) (net.Conn, error) {
			return dialer.DialContext(ctx, "tcp", addr)
		}))
	}
	if cfg.KeepaliveTime > 0 {
		opts = append(opts, grpc.WithKeepaliveParams(keepalive.ClientParameters{
			Time: cfg.KeepaliveTime, Timeout: 2 * cfg.KeepaliveTime, PermitWithoutStream: true}))
	}
	opts = append(opts, grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(cfg.MaxRecvMsgSize)))
	opts = append(opts, cfg.DialOptions...)
	conn, err := grpc.NewClient(cfg.Address, opts...)
	if err != nil {
		return nil, fmt.Errorf("gnmi: dial %s: %w", cfg.Address, err)
	}
	s := &Session{cfg: cfg, opts: opts, conn: conn, client: gnmipb.NewGNMIClient(conn)}
	s.rawCodec = prefilterCodec{encoding.GetCodecV2(protoenc.Name), cfg.Prefilter}
	s.rawOpts = []grpc.CallOption{grpc.ForceCodecV2(s.rawCodec)}
	if cfg.Prefilter != nil {
		s.streamOpts = s.rawOpts
	}
	return s, nil
}

// KeepAliveConfig returns the OS-level TCP keepalive configuration used by the session.
func (s *Session) KeepAliveConfig() net.KeepAliveConfig { return s.cfg.TCPKeepalive }

// TCPKeepaliveDisabled reports whether the session explicitly disabled OS-level TCP keepalive probes.
func (s *Session) TCPKeepaliveDisabled() bool { return s.cfg.DisableTCPKeepalive }

// Close releases the connection and any active dedicated stream connections.
func (s *Session) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for c := range s.extra {
		_ = c.Close()
	}
	clear(s.extra)
	return s.conn.Close()
}

// Redial replaces a connection that went silent without an error: the old one
// is closed first (Junos caps concurrent gRPC connections), which ends every
// open stream with an error, so each reports StreamDisconnected and
// resubscribes on the new connection after its backoff. No-op once closed.
func (s *Session) Redial() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	for c := range s.extra {
		_ = c.Close()
	}
	clear(s.extra)
	_ = s.conn.Close()
	conn, err := grpc.NewClient(s.cfg.Address, s.opts...)
	if err != nil { // the same target and options built the first client
		return
	}
	s.conn, s.client = conn, gnmipb.NewGNMIClient(conn)
}

func (s *Session) dialDedicated() (*grpc.ClientConn, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, fmt.Errorf("gnmi: session closed")
	}
	conn, err := grpc.NewClient(s.cfg.Address, s.opts...)
	if err != nil {
		return nil, fmt.Errorf("gnmi: dial %s: %w", s.cfg.Address, err)
	}
	if s.extra == nil {
		s.extra = map[*grpc.ClientConn]struct{}{}
	}
	s.extra[conn] = struct{}{}
	return conn, nil
}

func (s *Session) closeDedicated(conn *grpc.ClientConn) {
	s.mu.Lock()
	delete(s.extra, conn)
	s.mu.Unlock()
	_ = conn.Close()
}

func (s *Session) gnmi() gnmipb.GNMIClient {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.client
}

func (s *Session) authed(ctx context.Context) context.Context {
	return metadata.AppendToOutgoingContext(ctx, "username", s.cfg.Username, "password", s.cfg.Password)
}

// Capabilities runs the Capabilities RPC.
func (s *Session) Capabilities(ctx context.Context) (*gnmipb.CapabilityResponse, error) {
	return s.gnmi().Capabilities(s.authed(ctx), &gnmipb.CapabilityRequest{})
}

func (s *Session) request(mode gnmipb.SubscriptionList_Mode, subs []*gnmipb.Subscription, updatesOnly bool) *gnmipb.SubscribeRequest {
	return &gnmipb.SubscribeRequest{Request: &gnmipb.SubscribeRequest_Subscribe{Subscribe: &gnmipb.SubscriptionList{
		Mode: mode, Encoding: s.cfg.Encoding, Subscription: subs, UpdatesOnly: updatesOnly}}}
}

// Once runs a ONCE subscription and returns the updates received before sync.
func (s *Session) Once(ctx context.Context, subs []*gnmipb.Subscription) ([]*gnmipb.SubscribeResponse, error) {
	ctx, cancel := context.WithCancel(s.authed(ctx))
	defer cancel()
	stream, err := s.gnmi().Subscribe(ctx)
	if err != nil {
		return nil, err
	}
	if err := stream.Send(s.request(gnmipb.SubscriptionList_ONCE, subs, false)); err != nil {
		return nil, err
	}
	var out []*gnmipb.SubscribeResponse
	for {
		resp, err := stream.Recv()
		if err != nil {
			return out, fmt.Errorf("gnmi: stream ended before sync: %w", err)
		}
		if resp.GetSyncResponse() {
			return out, nil
		}
		out = append(out, resp)
	}
}

// Run keeps every stream subscribed until ctx is cancelled, reconnecting each
// one independently with bounded backoff.
func (s *Session) Run(ctx context.Context, streams []Stream, h Handler) {
	var wg sync.WaitGroup
	if s.cfg.Nudge > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.runNudge(ctx)
		}()
	}
	for _, st := range streams {
		wg.Add(1)
		go func(st Stream) {
			defer wg.Done()
			s.runStream(ctx, st, h)
		}(st)
	}
	wg.Wait()
}

// runNudge sends one sequential authenticated gNMI Get per interval while at
// least one Subscribe stream is connected. Junos MX204 rejects PROTO Get with
// Unimplemented before reading operational state, which still flushes jsd's
// output queue; all errors are ignored so a failing nudge never disturbs streams.
func (s *Session) runNudge(ctx context.Context) {
	timer := time.NewTimer(s.cfg.Nudge)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			if s.connected.Load() > 0 {
				callCtx, cancel := context.WithTimeout(s.authed(ctx), s.cfg.Nudge)
				_, _ = s.gnmi().Get(callCtx, &gnmipb.GetRequest{
					Path: []*gnmipb.Path{{Elem: []*gnmipb.PathElem{
						{Name: "system"}, {Name: "state"}, {Name: "hostname"},
					}}},
					Encoding: gnmipb.Encoding_PROTO,
				})
				cancel()
			}
			timer.Reset(s.cfg.Nudge)
		}
	}
}

func (s *Session) runStream(ctx context.Context, st Stream, h Handler) {
	if st.StartDelay > 0 {
		select {
		case <-time.After(st.StartDelay):
		case <-ctx.Done():
			return
		}
	}
	attempt := 0
	resetAfter := s.cfg.Backoff.Max / 2
	for {
		h.OnState(s.cfg.Name, st.Name, StreamConnecting, nil)
		syncedAt, err := s.subscribe(ctx, st, h)
		if ctx.Err() != nil {
			return
		}
		h.OnState(s.cfg.Name, st.Name, StreamDisconnected, err)
		if !syncedAt.IsZero() && time.Since(syncedAt) >= resetAfter {
			attempt = 0
		}
		select {
		case <-time.After(s.cfg.Backoff.delay(attempt)):
		case <-ctx.Done():
			return
		}
		attempt++
	}
}

// maxSyncTimeoutFactor bounds the total pre-sync duration of an actively
// streaming initial dump (e.g. a large Junos LSDB sharing a connection with
// other streams): each incoming notification extends the inactivity syncTimer,
// up to maxSyncTimeoutFactor × SyncTimeout total.
const maxSyncTimeoutFactor = 5

// subscribe runs one Subscribe RPC to completion. It reports when the stream
// reached sync (zero if never synced); runStream resets backoff only after
// sustained post-sync uptime.
func (s *Session) subscribe(ctx context.Context, st Stream, h Handler) (time.Time, error) {
	ctx, cancel := context.WithCancel(s.authed(ctx))
	defer cancel()
	var syncTimedOut, syncMaxTimedOut, silenceTimedOut atomic.Bool
	syncTimer := time.AfterFunc(s.cfg.SyncTimeout, func() { syncTimedOut.Store(true); cancel() })
	defer syncTimer.Stop()
	maxSyncTimeout := maxSyncTimeoutFactor * s.cfg.SyncTimeout
	maxSyncTimer := time.AfterFunc(maxSyncTimeout, func() { syncMaxTimedOut.Store(true); cancel() })
	defer maxSyncTimer.Stop()
	var silenceTimer *time.Timer
	defer func() {
		if silenceTimer != nil {
			silenceTimer.Stop()
		}
	}()
	syncErr := func(err error) error {
		if silenceTimedOut.Load() {
			return fmt.Errorf("gnmi: stream silent for %s, resubscribing", st.SilenceTimeout)
		}
		if syncMaxTimedOut.Load() {
			return fmt.Errorf("gnmi: no sync_response within %s (max sync cap)", maxSyncTimeout)
		}
		if syncTimedOut.Load() {
			return fmt.Errorf("gnmi: no sync_response within %s", s.cfg.SyncTimeout)
		}
		return err
	}
	rawHandler, useRaw := h.(RawHandler)
	codec := s.rawCodec
	var callOpts []grpc.CallOption
	if st.SkipPrefilter {
		useRaw = false
	} else if st.Prefilter != nil {
		codec = prefilterCodec{s.rawCodec.CodecV2, st.Prefilter}
		callOpts = []grpc.CallOption{grpc.ForceCodecV2(codec)}
	} else if useRaw {
		callOpts = s.rawOpts
	} else {
		callOpts = s.streamOpts
	}
	client := s.gnmi()
	if st.DedicatedConn {
		conn, err := s.dialDedicated()
		if err != nil {
			return time.Time{}, syncErr(err)
		}
		defer s.closeDedicated(conn)
		client = gnmipb.NewGNMIClient(conn)
	}
	stream, err := client.Subscribe(ctx, callOpts...)
	if err != nil {
		return time.Time{}, syncErr(err)
	}
	if err := stream.Send(s.request(gnmipb.SubscriptionList_STREAM, st.Subscriptions, st.UpdatesOnly)); err != nil {
		return time.Time{}, syncErr(err)
	}
	connected := false
	var syncedAt time.Time
	defer func() {
		if connected && !st.DedicatedConn {
			s.connected.Add(-1)
		}
	}()
	if useRaw {
		var frame rawFrame
		for {
			frame.buf = nil
			err := stream.RecvMsg(&frame)
			if err != nil {
				if frame.buf != nil {
					frame.buf.Free()
				}
				return syncedAt, syncErr(err)
			}
			if !syncedAt.IsZero() && silenceTimer != nil {
				silenceTimer.Reset(st.SilenceTimeout)
			}
			if !connected {
				connected = true
				if !st.DedicatedConn {
					s.connected.Add(1)
				}
				h.OnState(s.cfg.Name, st.Name, StreamConnected, nil)
			}
			// Stamped after the connect signal: see comment in the standard loop below.
			recv := time.Now()
			var raw []byte
			if frame.buf != nil {
				raw = frame.buf.ReadOnlyData()
			}
			if rawHandler.OnRawResponse(s.cfg.Name, st.Name, raw, recv) {
				if frame.buf != nil {
					frame.buf.Free()
				}
				if syncedAt.IsZero() {
					syncTimer.Reset(s.cfg.SyncTimeout)
				}
				continue
			}
			resp := new(gnmipb.SubscribeResponse)
			err = codec.unmarshalBytes(raw, resp)
			if frame.buf != nil {
				frame.buf.Free()
			}
			if err != nil {
				return syncedAt, err
			}
			if resp.GetSyncResponse() && syncedAt.IsZero() {
				syncedAt = recv
				syncTimer.Stop()
				maxSyncTimer.Stop()
				if st.SilenceTimeout > 0 {
					silenceTimer = time.AfterFunc(st.SilenceTimeout, func() { silenceTimedOut.Store(true); cancel() })
				}
				h.OnState(s.cfg.Name, st.Name, StreamSynced, nil)
			} else if syncedAt.IsZero() {
				syncTimer.Reset(s.cfg.SyncTimeout)
			}
			h.OnResponse(s.cfg.Name, st.Name, resp, recv)
		}
	}
	for {
		resp, err := stream.Recv()
		if err != nil {
			return syncedAt, syncErr(err)
		}
		if !syncedAt.IsZero() && silenceTimer != nil {
			silenceTimer.Reset(st.SilenceTimeout)
		}
		if !connected {
			connected = true
			if !st.DedicatedConn {
				s.connected.Add(1)
			}
			h.OnState(s.cfg.Name, st.Name, StreamConnected, nil)
		}
		// Stamped after the connect signal: the store reconciles away at sync
		// whatever it last saw before connectedAt, and a device that sends an
		// entity once, in the first response (Junos LLDP under ON_CHANGE), must
		// not have that entity dated earlier than the signal announcing it.
		recv := time.Now()
		if resp.GetSyncResponse() && syncedAt.IsZero() {
			syncedAt = recv
			syncTimer.Stop()
			maxSyncTimer.Stop()
			if st.SilenceTimeout > 0 {
				silenceTimer = time.AfterFunc(st.SilenceTimeout, func() { silenceTimedOut.Store(true); cancel() })
			}
			h.OnState(s.cfg.Name, st.Name, StreamSynced, nil)
		} else if syncedAt.IsZero() {
			syncTimer.Reset(s.cfg.SyncTimeout)
		}
		h.OnResponse(s.cfg.Name, st.Name, resp, recv)
	}
}
