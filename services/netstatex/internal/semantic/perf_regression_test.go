package semantic

import (
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/protobuf/proto"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

var decodeEightLeaves = []string{
	"in-octets", "out-octets",
	"in-pkts", "out-pkts",
	"in-errors", "out-errors",
	"in-discards", "out-discards",
}

func decodeEightFixtures() (prefix, full *gnmipb.SubscribeResponse) {
	prefix = sample(countersPrefix, decodeEightLeaves...)
	full = sample(nil, decodeEightLeaves...)
	for i, u := range full.GetUpdate().Update {
		u.Path = gnmitest.Path("interfaces", "interface[name=Ethernet7]", "state", "counters", decodeEightLeaves[i])
	}
	return prefix, full
}

func TestDecodeEight_smokeAssertions(t *testing.T) {
	prefix, full := decodeEightFixtures()
	for _, tc := range []struct {
		name string
		resp *gnmipb.SubscribeResponse
	}{
		{name: "prefix", resp: prefix},
		{name: "full_path", resp: full},
	} {
		t.Run(tc.name, func(t *testing.T) {
			msg := wire(t, tc.resp)
			if _, dropped := DropUnmodelled(nil, msg); dropped != 0 {
				t.Fatalf("DropUnmodelled dropped %d leaves; want 0", dropped)
			}
			decoded := &gnmipb.SubscribeResponse{}
			if err := proto.Unmarshal(msg, decoded); err != nil {
				t.Fatalf("proto.Unmarshal: %v", err)
			}
			res := NormalizeInto(nil, "dev001", decoded, recv)
			if res.Sync {
				t.Fatal("Sync = true; want false")
			}
			if res.DecodeErrors != 0 {
				t.Fatalf("DecodeErrors = %d; want 0", res.DecodeErrors)
			}
			if res.Unmapped != 0 {
				t.Fatalf("Unmapped = %d; want 0", res.Unmapped)
			}
			if len(res.Observations) != 8 {
				t.Fatalf("len(Observations) = %d; want 8", len(res.Observations))
			}
			for i, o := range res.Observations {
				if o.Device != "dev001" || o.Domain != DomainInterface || o.Interface != "Ethernet7" || !o.Field.IsCounter() || o.Uint < 100 {
					t.Fatalf("obs[%d] = %+v; want dev001/interface/Ethernet7 counter with Uint>=100", i, o)
				}
			}
		})
	}
}

func benchDecodeEight(b *testing.B, resp *gnmipb.SubscribeResponse) {
	msg := wire(b, resp)
	for _, tc := range []struct {
		name string
		scan bool
	}{
		{name: "decode_only", scan: false},
		{name: "prefilter+decode", scan: true},
	} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			buf := make([]byte, 0, len(msg))
			obs := make([]Observation, 0, 16)
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if tc.scan {
					var dropped int
					buf, dropped = DropUnmodelled(buf[:0], msg)
					if dropped != 0 {
						b.Fatalf("modelled leaf dropped: %d", dropped)
					}
				}
				decoded := &gnmipb.SubscribeResponse{}
				if err := proto.Unmarshal(msg, decoded); err != nil {
					b.Fatal(err)
				}
				res := NormalizeInto(obs[:0], "dev001", decoded, recv)
				if res.DecodeErrors != 0 || len(res.Observations) != 8 {
					b.Fatalf("normalize: errs=%d obs=%d", res.DecodeErrors, len(res.Observations))
				}
				obs = res.Observations
			}
		})
	}
	b.Run("fastpath", func(b *testing.B) {
		b.ReportAllocs()
		obs := make([]Observation, 0, 16)
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			res, pre, handled := DecodeCounterWireInto(obs[:0], "dev001", msg, recv)
			if !handled || pre != 0 || res.DecodeErrors != 0 || len(res.Observations) != 8 {
				b.Fatalf("fastpath: handled=%v pre=%d errs=%d obs=%d", handled, pre, res.DecodeErrors, len(res.Observations))
			}
			obs = res.Observations
		}
	})
}

func BenchmarkDecodeEight_Prefix(b *testing.B) {
	prefix, _ := decodeEightFixtures()
	benchDecodeEight(b, prefix)
}

func BenchmarkDecodeEight_FullPath(b *testing.B) {
	_, full := decodeEightFixtures()
	benchDecodeEight(b, full)
}
