package semantic

import (
	"math"
	"slices"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func ntpBoolVal(b bool) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: b}}
}

func ntpIntVal(v int64) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: v}}
}

func ntpJSONIETF(s string) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte(s)}}
}

func TestDomainNTP_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("ntp")
	if !ok || dom != DomainNTP {
		t.Fatalf("ValidDomain(\"ntp\") = (%q, %v), want (%q, true)", dom, ok, DomainNTP)
	}
	if !slices.Contains(AllDomains(), DomainNTP) {
		t.Fatalf("AllDomains() = %v, want DomainNTP present", AllDomains())
	}
	m, ok := Lookup("ntp.state")
	if !ok {
		t.Fatal("Lookup(\"ntp.state\") = false, want true")
	}
	if m.Domain != DomainNTP || m.Kind != "object" || m.Unit != "ntp" || m.Description == "" {
		t.Fatalf("Lookup(\"ntp.state\") = %+v, want domain=ntp kind=object unit=ntp", m)
	}
	expanded, err := Expand([]string{"ntp.*"})
	if err != nil || !slices.Equal(expanded, []string{"ntp.state"}) {
		t.Fatalf("Expand(ntp.*) = (%v, %v), want ([ntp.state], nil)", expanded, err)
	}
}

func TestNormalize_ntp_openConfigAndAristaAugments(t *testing.T) {
	// EOS 4.34 / 4.28: /system/ntp/state with arista-ntp-augments system-peer & auth-mismatch,
	// plus standard OpenConfig enabled & enable-ntp-auth.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796536801000000000,
		Prefix:    gnmitest.Path("system", "ntp", "state"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("enabled"), Val: ntpBoolVal(true)},
			{Path: gnmitest.Path("enable-ntp-auth"), Val: ntpBoolVal(false)},
			{Path: gnmitest.Path("arista-ntp-augments:auth-mismatch"), Val: ntpJSONIETF(`"0"`)},
			{Path: gnmitest.Path("arista-ntp-augments:system-peer"), Val: gnmitest.Str("10.2.0.17")},
		},
	}}}
	r := Normalize("bl631", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 4 {
		t.Fatalf("EOS state = %+v, want 4 obs 0 errs 0 unmapped", r)
	}
	byField := map[Field]Observation{}
	for _, o := range r.Observations {
		if o.Domain != DomainNTP || o.Interface != "" || o.NeighborKey != "" || o.Extra != nil {
			t.Fatalf("unexpected metadata on %+v (want DomainNTP, empty Interface/NeighborKey, nil Extra)", o)
		}
		byField[o.Field] = o
	}
	if !byField[NTPEnabled].Bool || byField[NTPAuthEnabled].Bool {
		t.Errorf("enabled/auth = (%v, %v), want (true, false)", byField[NTPEnabled].Bool, byField[NTPAuthEnabled].Bool)
	}
	if byField[NTPAuthMismatch].Uint != 0 {
		t.Errorf("auth-mismatch = %d, want 0", byField[NTPAuthMismatch].Uint)
	}
	if byField[NTPSystemPeer].Str != "10.2.0.17" {
		t.Errorf("system-peer = %q, want 10.2.0.17", byField[NTPSystemPeer].Str)
	}

	// Junos / EVO / ACX full path without prefix, including plain unprefixed system-peer & auth-mismatch.
	junosResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796536802000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("system", "ntp", "state", "enabled"), Val: ntpBoolVal(true)},
			{Path: gnmitest.Path("system", "ntp", "state", "enable-ntp-auth"), Val: ntpBoolVal(true)},
			{Path: gnmitest.Path("system", "ntp", "state", "auth-mismatch"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("system", "ntp", "state", "system-peer"), Val: gnmitest.Str("192.0.2.1")},
		},
	}}}
	jr := Normalize("lab-mx204-01", junosResp, recv)
	if jr.DecodeErrors != 0 || jr.Unmapped != 0 || len(jr.Observations) != 4 {
		t.Fatalf("Junos state = %+v, want 4 obs", jr)
	}
	if !jr.Observations[1].Bool || jr.Observations[2].Uint != 3 || jr.Observations[3].Str != "192.0.2.1" {
		t.Fatalf("Junos state values = %+v", jr.Observations)
	}
}

func TestNormalize_ntp_serversAndCanonicalSeconds(t *testing.T) {
	// Unit convention:
	// - OpenConfig openconfig-system servers/server/state/offset is nanoseconds (/1e9 -> seconds),
	//   verified live on Junos EVO (-154000 ns -> -0.000154 s).
	// - OpenConfig root-delay and root-dispersion are uint32 milliseconds (/1e3 -> seconds).
	srvPath := func(addr, leaf string) *gnmipb.Path {
		return gnmitest.Path("system", "ntp", "servers", "server[address="+addr+"]", "state", leaf)
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796536801000000000,
		Update: []*gnmipb.Update{
			{Path: srvPath("10.2.0.17", "address"), Val: gnmitest.Str("10.2.0.17")},
			{Path: srvPath("10.2.0.17", "port"), Val: gnmitest.Uint(123)},
			{Path: srvPath("10.2.0.17", "version"), Val: gnmitest.Uint(4)},
			{Path: srvPath("10.2.0.17", "association-type"), Val: gnmitest.Str("openconfig-system:SERVER")},
			{Path: srvPath("10.2.0.17", "iburst"), Val: ntpBoolVal(true)},
			{Path: srvPath("10.2.0.17", "prefer"), Val: ntpBoolVal(true)},
			{Path: srvPath("10.2.0.17", "network-instance"), Val: gnmitest.Str("MGMT")},
			{Path: srvPath("10.2.0.17", "stratum"), Val: gnmitest.Uint(1)},
			{Path: srvPath("10.2.0.17", "poll-interval"), Val: gnmitest.Uint(64)},
			{Path: srvPath("10.2.0.17", "root-delay"), Val: gnmitest.Uint(2500)},
			{Path: srvPath("10.2.0.17", "root-dispersion"), Val: gnmitest.Uint(123)},
			{Path: srvPath("10.2.0.17", "offset"), Val: ntpIntVal(-154000)},
			// Second server with JSON_IETF string-encoded int64 offset (RFC 7951) and zero delay.
			{Path: srvPath("10.2.0.18", "address"), Val: gnmitest.Str("10.2.0.18")},
			{Path: srvPath("10.2.0.18", "offset"), Val: ntpJSONIETF(`"2500000"`)},
			{Path: srvPath("10.2.0.18", "root-delay"), Val: gnmitest.Uint(0)},
		},
	}}}
	r := Normalize("lab-ptx10k-1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 15 {
		t.Fatalf("servers = %+v, want 15 obs 0 errs 0 unmapped", r)
	}

	bySrv := map[string]map[Field]Observation{}
	for _, o := range r.Observations {
		if o.Domain != DomainNTP || o.Interface != "" || o.Extra != nil || o.NeighborKey == "" {
			t.Fatalf("unexpected server observation metadata: %+v", o)
		}
		if bySrv[o.NeighborKey] == nil {
			bySrv[o.NeighborKey] = map[Field]Observation{}
		}
		bySrv[o.NeighborKey][o.Field] = o
	}

	s1 := bySrv["10.2.0.17"]
	if s1[NTPServerAddress].Str != "10.2.0.17" ||
		s1[NTPPort].Uint != 123 ||
		s1[NTPVersion].Uint != 4 ||
		s1[NTPAssociationType].Str != "SERVER" ||
		!s1[NTPIburst].Bool ||
		!s1[NTPPrefer].Bool ||
		s1[NTPNetworkInstance].Str != "MGMT" ||
		s1[NTPStratum].Uint != 1 ||
		s1[NTPPollInterval].Uint != 64 {
		t.Fatalf("s1 scalar fields = %+v", s1)
	}
	if s1[NTPOffset].Float != -0.000154 {
		t.Errorf("s1 NTPOffset = %g, want exact -0.000154 s (from -154000 ns)", s1[NTPOffset].Float)
	}
	if math.Abs(s1[NTPRootDelay].Float-2.5) > 1e-12 {
		t.Errorf("s1 NTPRootDelay = %g, want 2.5 s (from 2500 ms)", s1[NTPRootDelay].Float)
	}
	if math.Abs(s1[NTPRootDispersion].Float-0.123) > 1e-12 {
		t.Errorf("s1 NTPRootDispersion = %g, want 0.123 s (from 123 ms)", s1[NTPRootDispersion].Float)
	}

	s2 := bySrv["10.2.0.18"]
	if math.Abs(s2[NTPOffset].Float-0.0025) > 1e-12 || s2[NTPRootDelay].Float != 0 {
		t.Errorf("s2 offset/delay = (%g, %g), want (0.0025, 0)", s2[NTPOffset].Float, s2[NTPRootDelay].Float)
	}
}

func TestNormalize_ntp_deletesUnmappedDecodeErrorsAndDisjoint(t *testing.T) {
	// Entity delete on /system/ntp/servers/server[address=X]
	rDel := Normalize("d1", gnmitest.Delete(1, gnmitest.Path("system", "ntp", "servers", "server[address=10.2.0.17]")), recv)
	if rDel.DecodeErrors != 0 || rDel.Unmapped != 0 || len(rDel.Observations) != 1 {
		t.Fatalf("server delete = %+v", rDel)
	}
	if got := rDel.Observations[0]; !got.Delete || got.Domain != DomainNTP || got.NeighborKey != "10.2.0.17" || got.Field != "" || got.Interface != "" || got.Extra != nil {
		t.Fatalf("server delete obs = %+v", got)
	}

	// Container and leaf deletes under /system/ntp.
	delCases := []struct {
		name     string
		path     *gnmipb.Path
		wantKey  string
		wantLeaf Field
	}{
		{"server state", gnmitest.Path("system", "ntp", "servers", "server[address=10.0.0.1]", "state"), "10.0.0.1", ""},
		{"server container", gnmitest.Path("system", "ntp", "servers", "server"), "", NTPServersEntity},
		{"servers container", gnmitest.Path("system", "ntp", "servers"), "", NTPServersEntity},
		{"state container", gnmitest.Path("system", "ntp", "state"), "", NTPSysEntity},
		{"ntp root", gnmitest.Path("system", "ntp"), "", ""},
		{"system-peer leaf", gnmitest.Path("system", "ntp", "state", "system-peer"), "", NTPSystemPeer},
	}
	for _, tc := range delCases {
		res := Normalize("d1", gnmitest.Delete(2, tc.path), recv)
		if res.DecodeErrors != 0 || res.Unmapped != 0 || len(res.Observations) != 1 {
			t.Fatalf("%s delete = %+v", tc.name, res)
		}
		o := res.Observations[0]
		if !o.Delete || o.Domain != DomainNTP || o.NeighborKey != tc.wantKey || o.Field != tc.wantLeaf {
			t.Errorf("%s delete obs = %+v, want key=%q field=%q", tc.name, o, tc.wantKey, tc.wantLeaf)
		}
	}

	// Unmapped paths and container updates.
	unmapped := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 3,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("system", "ntp", "ntp-keys", "ntp-key[key-id=1]", "state", "key-type"), Val: gnmitest.Str("NTP_MD5")},
			{Path: gnmitest.Path("system", "ntp", "state", "unknown-leaf"), Val: gnmitest.Str("x")},
			{Path: gnmitest.Path("system", "ntp", "servers", "server[address=]", "state", "stratum"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("system", "ntp", "servers", "server[address=1.2.3.4]", "config", "address"), Val: gnmitest.Str("1.2.3.4")},
			{Path: gnmitest.Path("system", "ntp", "servers", "server[address=1.2.3.4]", "state", "unknown"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("system", "ntp", "servers", "server"), Val: gnmitest.Str("x")},
			{Path: gnmitest.Path("system", "ntp"), Val: gnmitest.Str("x")},
		},
	}}}
	ru := Normalize("d1", unmapped, recv)
	if len(ru.Observations) != 0 || ru.DecodeErrors != 0 || ru.Unmapped != 7 {
		t.Fatalf("unmapped = %+v, want Unmapped=7", ru)
	}

	// Decode errors.
	bad := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 4,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("system", "ntp", "state", "enabled"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("system", "ntp", "state", "auth-mismatch"), Val: ntpIntVal(-1)},
			{Path: gnmitest.Path("system", "ntp", "servers", "server[address=1.2.3.4]", "state", "offset"), Val: gnmitest.Str("bad")},
			{Path: gnmitest.Path("system", "ntp", "servers", "server[address=1.2.3.4]", "state", "stratum"), Val: gnmitest.Str("abc")},
			{Path: gnmitest.Path("system", "ntp", "servers", "server[address=1.2.3.4]", "state", "iburst"), Val: gnmitest.Str("nope")},
		},
	}}}
	rb := Normalize("d1", bad, recv)
	if len(rb.Observations) != 0 || rb.DecodeErrors != 5 {
		t.Fatalf("bad = %+v, want DecodeErrors=5", rb)
	}

	// Disjointness with other "system" root classifiers.
	other := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 5,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("system", "state", "hostname"), Val: gnmitest.Str("r1")},
			{Path: gnmitest.Path("system", "alarms", "alarm[id=A1]", "state", "severity"), Val: gnmitest.Str("MAJOR")},
			{Path: gnmitest.Path("system", "cpus", "cpu[index=ALL]", "state", "total", "instant"), Val: gnmitest.Uint(10)},
			{Path: gnmitest.Path("system", "memory", "state", "physical"), Val: gnmitest.Uint(1024)},
		},
	}}}
	ro := Normalize("d1", other, recv)
	if ro.DecodeErrors != 0 || ro.Unmapped != 0 || len(ro.Observations) != 4 {
		t.Fatalf("other system domains = %+v", ro)
	}
	wantDomains := []Domain{DomainSystem, DomainAlarms, DomainResources, DomainResources}
	for i, w := range wantDomains {
		if ro.Observations[i].Domain != w {
			t.Errorf("obs[%d].Domain = %q, want %q", i, ro.Observations[i].Domain, w)
		}
	}
}

func TestNormalize_ntp_subcontainerDeleteMarkersDistinct(t *testing.T) {
	stateDel := Normalize("d1", gnmitest.Delete(1, gnmitest.Path("system", "ntp", "state")), recv)
	serversDel := Normalize("d1", gnmitest.Delete(1, gnmitest.Path("system", "ntp", "servers")), recv)
	serverListDel := Normalize("d1", gnmitest.Delete(1, gnmitest.Path("system", "ntp", "servers", "server")), recv)
	ntpRootDel := Normalize("d1", gnmitest.Delete(1, gnmitest.Path("system", "ntp")), recv)
	serverOneDel := Normalize("d1", gnmitest.Delete(1, gnmitest.Path("system", "ntp", "servers", "server[address=10.0.0.1]")), recv)

	for name, r := range map[string]Result{
		"state":      stateDel,
		"servers":    serversDel,
		"serverList": serverListDel,
		"ntpRoot":    ntpRootDel,
		"serverOne":  serverOneDel,
	} {
		if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 1 || !r.Observations[0].Delete {
			t.Fatalf("%s delete = %+v", name, r)
		}
	}
	sf := stateDel.Observations[0].Field
	svf := serversDel.Observations[0].Field
	slf := serverListDel.Observations[0].Field
	if sf != NTPSysEntity || svf != NTPServersEntity || slf != NTPServersEntity {
		t.Fatalf("unexpected KindEntity markers: state=%q servers=%q serverList=%q", sf, svf, slf)
	}
	if ntpRootDel.Observations[0].Field != "" {
		t.Fatalf("ntp root delete Field = %q, want empty", ntpRootDel.Observations[0].Field)
	}
	if o := serverOneDel.Observations[0]; o.NeighborKey != "10.0.0.1" || o.Field != "" {
		t.Fatalf("single server delete = %+v, want NeighborKey=10.0.0.1 Field=\"\"", o)
	}
}
