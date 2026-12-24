package engine

import (
	"context"
	"io"
	"log/slog"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/config"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// blackhole is a TCP proxy whose freeze stops forwarding on every open
// connection without closing either socket: bytes keep being read and are
// dropped, so neither side sees FIN, RST or a full buffer. Connections
// accepted after freeze forward normally (the device came back).
type blackhole struct {
	ln      net.Listener
	backend string

	mu       sync.Mutex
	conns    []*bhConn
	accepted int
}

type bhConn struct {
	frozen    atomic.Bool
	clientEOF chan struct{} // closed once the client side of this connection is closed
}

func newBlackhole(t *testing.T, backend string) *blackhole {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := &blackhole{ln: ln, backend: backend}
	t.Cleanup(func() { _ = ln.Close() })
	go p.serve(t)
	return p
}

func (p *blackhole) serve(t *testing.T) {
	for {
		c, err := p.ln.Accept()
		if err != nil {
			return
		}
		b, err := net.Dial("tcp", p.backend)
		if err != nil {
			_ = c.Close()
			continue
		}
		t.Cleanup(func() { _ = c.Close(); _ = b.Close() })
		bc := &bhConn{clientEOF: make(chan struct{})}
		p.mu.Lock()
		p.conns = append(p.conns, bc)
		p.accepted++
		p.mu.Unlock()
		go func() { pipe(b, c, &bc.frozen); close(bc.clientEOF) }()
		go pipe(c, b, &bc.frozen)
	}
}

// pipe copies src to dst until src ends, dropping bytes once frozen.
func pipe(dst io.Writer, src io.Reader, frozen *atomic.Bool) {
	buf := make([]byte, 32<<10)
	for {
		n, err := src.Read(buf)
		if n > 0 && !frozen.Load() {
			_, _ = dst.Write(buf[:n])
		}
		if err != nil {
			return
		}
	}
}

// freeze black-holes every connection open now and returns them.
func (p *blackhole) freeze() []*bhConn {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, c := range p.conns {
		c.frozen.Store(true)
	}
	return append([]*bhConn{}, p.conns...)
}

func (p *blackhole) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.accepted
}

// A path that stops carrying bytes without closing (power loss, RE switchover,
// a firewall dropping flow state) must not leave the device LIVE with frozen
// data: the engine redials once the interface stream has been silent for
// redialAfter × stale_after, every domain (ON_CHANGE ones included) leaves
// LIVE, and the old connection is closed before the new Subscribe.
func TestEngine_blackholedPath_redialsAndEveryDomainLeavesLive(t *testing.T) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := gnmitest.Listen(lis)
	t.Cleanup(srv.Stop)
	const sec = int64(time.Second)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if first(req) != "interfaces" {
			_ = send(gnmitest.Sync())
			<-ctx.Done()
			return nil
		}
		ts := 10 * sec
		sendAll(send, octets("Ethernet1", 0, 0, ts))
		_ = send(gnmitest.Sync())
		tick := time.NewTicker(100 * time.Millisecond)
		defer tick.Stop()
		for n := uint64(1); ; n++ {
			select {
			case <-ctx.Done():
				return nil
			case <-tick.C:
				ts += step
				sendAll(send, octets("Ethernet1", n*1000, n*1000, ts))
			}
		}
	}
	proxy := newBlackhole(t, lis.Addr().String())
	host, port, _ := net.SplitHostPort(proxy.ln.Addr().String())
	t.Setenv("NSX_TEST_PW", "pw")
	cfg, err := config.Parse(strings.NewReader(`
telemetry:
  stale_after: 300ms
  interface_sample_interval: 100ms
devices:
  - name: fake1
    address: ` + host + `
    port: ` + port + `
    platform: openconfig
    auth: { username: u, password_env: NSX_TEST_PW }
`))
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(cfg, &sink{}, slog.Default(), WithTickInterval(20*time.Millisecond), WithStartupStagger(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	run(t, e)
	st := e.Store()
	allLive := func() bool {
		d, ok := st.Device("fake1")
		if !ok || len(d.Domains) == 0 {
			return false
		}
		for _, h := range d.Domains {
			if h.TelemetryState != state.Live {
				return false
			}
		}
		return true
	}
	waitFor(t, allLive, "every domain live")
	calls := srv.SubscribeCalls()
	old := proxy.freeze()
	frozenAt := time.Now()

	left := map[string]bool{}
	waitFor(t, func() bool {
		d, _ := st.Device("fake1")
		for name, h := range d.Domains {
			if h.TelemetryState != state.Live {
				left[string(name)] = true
			}
		}
		return len(left) == len(d.Domains)
	}, "every domain to leave LIVE")
	// Bound: redialAfter (3) × stale_after plus a tick; far below OS TCP timers.
	if took := time.Since(frozenAt); took > 2*time.Second {
		t.Fatalf("detection took %s", took)
	}
	waitFor(t, func() bool { return proxy.count() > len(old) && srv.SubscribeCalls() > calls }, "a new connection and Subscribe")
	for i, c := range old {
		select {
		case <-c.clientEOF:
		default:
			t.Fatalf("old connection %d still open after the redial", i)
		}
	}
	waitFor(t, allLive, "every domain live again on the new connection")
}
