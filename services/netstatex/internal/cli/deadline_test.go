package cli

import (
	"context"
	"sync/atomic"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

// A deadline on the stream's context travels to the device as grpc-timeout. When
// the device's timer fires first it hangs up, and healthy ports print as STALE.
func TestTimeLimitedCommands_streamCarriesNoDeadline(t *testing.T) {
	for _, args := range [][]string{
		{"subscribe", "-duration", "300ms", "fake1", "interface"},
		{"snapshot", "-wait", "5s", "fake1", "lldp"},
	} {
		t.Run(args[0], func(t *testing.T) {
			srv := scripted(t)
			script := srv.OnSubscribe
			var streams, limited atomic.Int32
			srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
				streams.Add(1)
				if _, ok := ctx.Deadline(); ok {
					limited.Add(1)
				}
				return script(ctx, req, send)
			}
			c, out, errOut := newCLI(srv)
			full := append([]string{args[0], "-config", writeConfig(t, srv)}, args[1:]...)
			if code := c.Run(full); code != 0 {
				t.Fatalf("code = %d\n%s%s", code, out, errOut)
			}
			if streams.Load() == 0 || limited.Load() != 0 {
				t.Errorf("%d of %d streams carry a deadline, want none", limited.Load(), streams.Load())
			}
		})
	}
}
