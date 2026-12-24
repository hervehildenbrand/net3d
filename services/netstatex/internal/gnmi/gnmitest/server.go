// Package gnmitest is an in-process fake gNMI target for tests. It serves
// Capabilities and Subscribe over a bufconn listener and lets each test script
// the Subscribe stream: send notifications, sync, sleep, fail, or hold open.
package gnmitest

import (
	"context"
	"fmt"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
)

// Sender pushes one response to the subscribed client.
type Sender func(*gnmipb.SubscribeResponse) error

// Server is a scriptable fake target.
type Server struct {
	gnmipb.UnimplementedGNMIServer

	// Caps is returned by Capabilities verbatim; nil yields a minimal default.
	Caps *gnmipb.CapabilityResponse
	// OnSubscribe scripts one Subscribe RPC. Return nil to end the stream cleanly,
	// a status error to fail it, or block on ctx.Done() to keep it open.
	OnSubscribe func(ctx context.Context, req *gnmipb.SubscribeRequest, send Sender) error
	// OnGet scripts one Get RPC; nil returns Unimplemented (like Junos on PROTO).
	OnGet func(ctx context.Context, req *gnmipb.GetRequest) (*gnmipb.GetResponse, error)

	gs         *grpc.Server
	lis        *bufconn.Listener // set by New only; Address/DialOptions need it
	calls      atomic.Int32
	nudgeCalls atomic.Int32

	mu              sync.Mutex
	lastUser        string
	lastPass        string
	lastContentType string
}

// New starts an in-memory fake target and stops it when the test ends.
func New(t testing.TB) *Server {
	lis := bufconn.Listen(1 << 20)
	s := Listen(lis)
	s.lis = lis
	t.Cleanup(s.Stop)
	return s
}

// Listen serves the fake target on any listener, such as a TCP socket, so a
// load generator can run in its own process. Stop releases it.
func Listen(lis net.Listener) *Server {
	s := &Server{gs: grpc.NewServer()}
	gnmipb.RegisterGNMIServer(s.gs, s)
	go func() { _ = s.gs.Serve(lis) }()
	return s
}

// Stop shuts the server down.
func (s *Server) Stop() { s.gs.Stop() }

// Address is the passthrough target to dial with DialOptions (in-memory only).
func (s *Server) Address() string { return "passthrough:///gnmitest" }

// DialOptions connect a gRPC client to this in-memory server (New only).
func (s *Server) DialOptions() []grpc.DialOption {
	return []grpc.DialOption{
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return s.lis.DialContext(ctx) }),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
	}
}

// SubscribeCalls counts Subscribe RPCs that delivered a request.
func (s *Server) SubscribeCalls() int { return int(s.calls.Load()) }

// NudgeCalls counts Get RPCs received by the fake target.
func (s *Server) NudgeCalls() int { return int(s.nudgeCalls.Load()) }

// LastCredentials returns the username/password metadata of the latest RPC.
func (s *Server) LastCredentials() (string, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastUser, s.lastPass
}

func (s *Server) record(ctx context.Context) {
	md, _ := metadata.FromIncomingContext(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastUser, s.lastPass, s.lastContentType = first(md, "username"), first(md, "password"), first(md, "content-type")
}

// LastContentType returns the content-type header of the latest RPC.
func (s *Server) LastContentType() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastContentType
}

func first(md metadata.MD, k string) string {
	if v := md.Get(k); len(v) > 0 {
		return v[0]
	}
	return ""
}

func (s *Server) Capabilities(ctx context.Context, _ *gnmipb.CapabilityRequest) (*gnmipb.CapabilityResponse, error) {
	s.record(ctx)
	if s.Caps != nil {
		return s.Caps, nil
	}
	return &gnmipb.CapabilityResponse{GNMIVersion: "0.7.0", SupportedEncodings: []gnmipb.Encoding{gnmipb.Encoding_JSON_IETF}}, nil
}

func (s *Server) Get(ctx context.Context, req *gnmipb.GetRequest) (*gnmipb.GetResponse, error) {
	s.record(ctx)
	s.nudgeCalls.Add(1)
	if s.OnGet != nil {
		return s.OnGet(ctx, req)
	}
	return nil, status.Error(codes.Unimplemented, "gnmitest: no OnGet script")
}

func (s *Server) Subscribe(stream gnmipb.GNMI_SubscribeServer) error {
	s.record(stream.Context())
	req, err := stream.Recv()
	if err != nil {
		return err
	}
	s.calls.Add(1)
	if s.OnSubscribe == nil {
		return status.Error(codes.Unimplemented, "gnmitest: no OnSubscribe script")
	}
	return s.OnSubscribe(stream.Context(), req, stream.Send)
}

// Path builds a gNMI path from elements; "interface[name=Ethernet1]" sets a key.
func Path(elems ...string) *gnmipb.Path {
	p := &gnmipb.Path{}
	for _, e := range elems {
		pe := &gnmipb.PathElem{Name: e}
		if i := strings.IndexByte(e, '['); i > 0 && strings.HasSuffix(e, "]") {
			pe.Name = e[:i]
			pe.Key = map[string]string{}
			for _, kv := range strings.Split(e[i+1:len(e)-1], "][") {
				if k, v, ok := strings.Cut(kv, "="); ok {
					pe.Key[k] = v
				}
			}
		}
		p.Elem = append(p.Elem, pe)
	}
	return p
}

// Update wraps one leaf update in a SubscribeResponse with the given timestamp (ns).
func Update(ts int64, path *gnmipb.Path, val *gnmipb.TypedValue) *gnmipb.SubscribeResponse {
	return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: ts, Update: []*gnmipb.Update{{Path: path, Val: val}}}}}
}

// Delete wraps one delete in a SubscribeResponse.
func Delete(ts int64, path *gnmipb.Path) *gnmipb.SubscribeResponse {
	return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: ts, Delete: []*gnmipb.Path{path}}}}
}

// Sync is the sync_response marker.
func Sync() *gnmipb.SubscribeResponse {
	return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_SyncResponse{SyncResponse: true}}
}

// ScaleStream scripts a load-generating target: the interface stream syncs and
// then emits one notification per interface per interval carrying eight counter
// leaves, the shape EOS produces at scale; any other stream syncs and holds.
// Shared by the in-process scale test and the out-of-process gnmifake binary.
func ScaleStream(ifaces int, interval time.Duration) func(context.Context, *gnmipb.SubscribeRequest, Sender) error {
	return func(ctx context.Context, req *gnmipb.SubscribeRequest, send Sender) error {
		if err := send(Sync()); err != nil {
			return err
		}
		subs := req.GetSubscribe().GetSubscription()
		if len(subs) == 0 || subs[0].GetPath().GetElem()[0].GetName() != "interfaces" {
			<-ctx.Done()
			return nil
		}
		leaves := []string{"in-octets", "out-octets", "in-pkts", "out-pkts",
			"in-errors", "out-errors", "in-discards", "out-discards"}
		paths := make([][]*gnmipb.Path, ifaces)
		for i := range paths {
			iface := fmt.Sprintf("Ethernet%d", i+1)
			for _, leaf := range leaves {
				paths[i] = append(paths[i], Path("interfaces", "interface[name="+iface+"]", "state", "counters", leaf))
			}
		}
		tick := time.NewTicker(interval)
		defer tick.Stop()
		var n uint64
		for {
			select {
			case <-ctx.Done():
				return nil
			case now := <-tick.C:
				n++
				for i := range paths {
					ups := make([]*gnmipb.Update, 0, len(paths[i]))
					for _, p := range paths[i] {
						ups = append(ups, &gnmipb.Update{Path: p, Val: Uint(n * 1_000_000)})
					}
					resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{
						Update: &gnmipb.Notification{Timestamp: now.UnixNano(), Update: ups}}}
					if err := send(resp); err != nil {
						return nil // client went away; end the stream quietly
					}
				}
			}
		}
	}
}

// Uint, Str are TypedValue helpers.
func Uint(v uint64) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: v}}
}
func Str(s string) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: s}}
}
