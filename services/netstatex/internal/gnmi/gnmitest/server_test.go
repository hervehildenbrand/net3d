package gnmitest

import (
	"context"
	"net"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

func TestListen_servesCapabilitiesOverTCP(t *testing.T) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := Listen(lis)
	t.Cleanup(s.Stop)

	conn, err := grpc.NewClient(lis.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	caps, err := gnmipb.NewGNMIClient(conn).Capabilities(ctx, &gnmipb.CapabilityRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if caps.GetGNMIVersion() != "0.7.0" {
		t.Fatalf("gnmi version %q", caps.GetGNMIVersion())
	}
}

func TestScaleStream_interfacesSyncThenOneNotificationPerInterfacePerTick(t *testing.T) {
	var got []*gnmipb.SubscribeResponse
	send := func(r *gnmipb.SubscribeResponse) error { got = append(got, r); return nil }
	req := &gnmipb.SubscribeRequest{Request: &gnmipb.SubscribeRequest_Subscribe{Subscribe: &gnmipb.SubscriptionList{
		Subscription: []*gnmipb.Subscription{{Path: Path("interfaces", "interface", "state", "counters")}}}}}

	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Millisecond)
	defer cancel()
	if err := ScaleStream(3, 10*time.Millisecond)(ctx, req, send); err != nil {
		t.Fatal(err)
	}
	if len(got) < 4 || got[0].GetSyncResponse() != true {
		t.Fatalf("want sync then notifications, got %d responses", len(got))
	}
	// Every tick yields exactly one notification per interface, eight counter leaves each.
	body := got[1:]
	if len(body)%3 != 0 {
		t.Fatalf("%d notifications is not a multiple of 3 interfaces", len(body))
	}
	for i, r := range body {
		n := r.GetUpdate()
		if len(n.GetUpdate()) != 8 {
			t.Fatalf("notification %d carries %d leaves, want 8", i, len(n.GetUpdate()))
		}
		if name := n.GetUpdate()[0].GetPath().GetElem()[1].GetKey()["name"]; name == "" {
			t.Fatalf("notification %d has no interface key", i)
		}
	}
}

func TestScaleStream_otherStreamsSyncAndHold(t *testing.T) {
	var got []*gnmipb.SubscribeResponse
	send := func(r *gnmipb.SubscribeResponse) error { got = append(got, r); return nil }
	req := &gnmipb.SubscribeRequest{Request: &gnmipb.SubscribeRequest_Subscribe{Subscribe: &gnmipb.SubscriptionList{
		Subscription: []*gnmipb.Subscription{{Path: Path("lldp", "interfaces")}}}}}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if err := ScaleStream(3, 5*time.Millisecond)(ctx, req, send); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !got[0].GetSyncResponse() {
		t.Fatalf("lldp stream should sync once and hold, got %d responses", len(got))
	}
}
