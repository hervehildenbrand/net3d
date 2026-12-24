package semantic

import (
	"reflect"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_eosAggregationFixture_mapsLagAndAggregateIDWithZeroDecodeErrors(t *testing.T) {
	obs, syncs, _, decodeErrs := normalizeAll(t, "eos-4.34.0F", "leaf01", "aggregation.json")
	if syncs != 1 || decodeErrs != 0 {
		t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
	}
	byIf := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainInterface {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		if byIf[o.Interface] == nil {
			byIf[o.Interface] = map[Field]Observation{}
		}
		byIf[o.Interface][o.Field] = o
	}
	pc11 := byIf["Port-Channel11"]
	if pc11[LagType].Str != "LACP" || pc11[LagSpeed].Uint != 50000 {
		t.Fatalf("Port-Channel11 = %+v, want LACP + 50000 Mbps", pc11)
	}
	pc1 := byIf["Port-Channel1"]
	if pc1[LagType].Str != "LACP" || pc1[LagSpeed].Uint != 0 {
		t.Fatalf("Port-Channel1 = %+v, want LACP + 0 Mbps", pc1)
	}
	if got := byIf["Ethernet11"][AggregateID].Str; got != "Port-Channel11" {
		t.Errorf("Ethernet11 aggregate_id = %q, want Port-Channel11", got)
	}
	if got := byIf["Ethernet12"][AggregateID].Str; got != "Port-Channel11" {
		t.Errorf("Ethernet12 aggregate_id = %q, want Port-Channel11", got)
	}
}

func TestNormalize_eosLACPFixture_mapsMemberSyncCollectingDistributingWithZeroDecodeErrors(t *testing.T) {
	obs, syncs, _, decodeErrs := normalizeAll(t, "eos-4.34.0F", "leaf01", "lacp.json")
	if syncs != 1 || decodeErrs != 0 {
		t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
	}
	byMember := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainInterface {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		if byMember[o.Interface] == nil {
			byMember[o.Interface] = map[Field]Observation{}
		}
		byMember[o.Interface][o.Field] = o
	}
	e2 := byMember["Ethernet2"]
	if e2[LACPSyncState].Scope().Key != "Port-Channel1" || e2[LACPSyncState].Str != "OUT_SYNC" {
		t.Fatalf("Ethernet2 sync = %+v, want bundle=Port-Channel1 OUT_SYNC", e2[LACPSyncState])
	}
	if e2[LACPCollecting].Bool || e2[LACPDistributing].Bool {
		t.Fatalf("Ethernet2 collecting=%v distributing=%v, want false/false", e2[LACPCollecting].Bool, e2[LACPDistributing].Bool)
	}
	e11 := byMember["Ethernet11"]
	if e11[LACPSyncState].Scope().Key != "Port-Channel11" || e11[LACPSyncState].Str != "IN_SYNC" ||
		!e11[LACPCollecting].Bool || !e11[LACPDistributing].Bool || e11[LACPActivity].Str != "ACTIVE" {
		t.Fatalf("Ethernet11 LACP = %+v", e11)
	}
	e12 := byMember["Ethernet12"]
	if e12[LACPActorSyncTransitions].Uint != 37 || e12[LACPPartnerSyncTransitions].Uint != 32 {
		t.Fatalf("Ethernet12 sync transitions = actor:%d partner:%d, want 37/32",
			e12[LACPActorSyncTransitions].Uint, e12[LACPPartnerSyncTransitions].Uint)
	}
	if _, ok := e12[LACPErrors]; !ok || e12[LACPErrors].Uint != 0 || e12[LACPRxErrors].Uint != 0 || e12[LACPTxErrors].Uint != 0 {
		t.Fatalf("Ethernet12 error counters missing or non-zero: %+v", e12)
	}
	if _, ok := e12[LACPSelected]; !ok || !e12[LACPSelected].Bool {
		t.Fatalf("Ethernet12 selected = %+v, want true", e12[LACPSelected])
	}
	if e12[LACPTimeout].Str != "LONG" {
		t.Fatalf("Ethernet12 timeout = %q, want LONG", e12[LACPTimeout].Str)
	}
}

func TestNormalize_lacpSelectedBoolAndStringFormsAndDeletes(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/1]", "state", "selected"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/2]", "state", "selected"), Val: gnmitest.Str("unselected")},
			{Path: gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/1]", "state", "timeout"), Val: gnmitest.Str("openconfig-lacp:SHORT")},
			{Path: gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/1]", "state", "counters", "lacp-errors"), Val: gnmitest.Uint(3)},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/1]", "state", "counters", "lacp-errors"),
			gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/1]", "state", "selected"),
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 6 {
		t.Fatalf("got %d obs, %d errs: %+v", len(r.Observations), r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Field != LACPSelected || !r.Observations[0].Bool {
		t.Errorf("bool selected = %+v", r.Observations[0])
	}
	if r.Observations[1].Field != LACPSelected || r.Observations[1].Bool {
		t.Errorf("string unselected = %+v", r.Observations[1])
	}
	if r.Observations[2].Field != LACPTimeout || r.Observations[2].Str != "SHORT" {
		t.Errorf("timeout = %+v", r.Observations[2])
	}
	if r.Observations[3].Field != LACPErrors || r.Observations[3].Uint != 3 {
		t.Errorf("lacp-errors = %+v", r.Observations[3])
	}
	if !r.Observations[4].Delete || r.Observations[4].Field != LACPErrors {
		t.Errorf("lacp-errors delete = %+v", r.Observations[4])
	}
	if !r.Observations[5].Delete || r.Observations[5].Field != LACPSelected {
		t.Errorf("selected delete = %+v", r.Observations[5])
	}
}

func TestNormalize_lagMinLinksMembersAndLACPDelete(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("interfaces", "interface[name=ae0]", "aggregation", "state", "min-links"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("interfaces", "interface[name=ae0]", "aggregation", "state", "member"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_LeaflistVal{
				LeaflistVal: &gnmipb.ScalarArray{Element: []*gnmipb.TypedValue{gnmitest.Str("et-0/0/1"), gnmitest.Str("et-0/0/2")}},
			}}},
			{Path: gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/1]", "state", "synchronization"), Val: gnmitest.Str("openconfig-lacp:IN_SYNC")},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("lacp", "interfaces", "interface[name=ae0]", "members", "member[interface=et-0/0/2]"),
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 4 {
		t.Fatalf("got %d obs, %d errs: %+v", len(r.Observations), r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Field != LagMinLinks || r.Observations[0].Uint != 2 {
		t.Errorf("obs[0] = %+v", r.Observations[0])
	}
	if r.Observations[1].Field != LagMembers || !reflect.DeepEqual(r.Observations[1].Strs, []string{"et-0/0/1", "et-0/0/2"}) {
		t.Errorf("obs[1] = %+v", r.Observations[1])
	}
	if r.Observations[2].Field != LACPSyncState || r.Observations[2].Str != "IN_SYNC" || r.Observations[2].Interface != "et-0/0/1" || r.Observations[2].Scope().Key != "ae0" {
		t.Errorf("obs[2] = %+v", r.Observations[2])
	}
	if !r.Observations[3].Delete || r.Observations[3].Field != LACPMember || r.Observations[3].Interface != "et-0/0/2" || r.Observations[3].Scope().Key != "ae0" {
		t.Errorf("obs[3] = %+v", r.Observations[3])
	}
}

func lacpSelectedUpdate(val string) *gnmipb.SubscribeResponse {
	return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("lacp", "interfaces", "interface[name=Port-Channel12]", "members", "member[interface=Ethernet12]", "state", "selected"), Val: gnmitest.Str(val)},
		},
	}}}
}

// Arista's selected-enum has three values: selected, unselected and standby.
func TestNormalize_lacpSelectedStandby_readsAsNotSelectedWithoutDecodeError(t *testing.T) {
	for _, val := range []string{"standby", "arista-lacp-augments:standby", "STANDBY"} {
		r := Normalize("lf1", lacpSelectedUpdate(val), recv)
		if r.DecodeErrors != 0 || len(r.Observations) != 1 {
			t.Fatalf("%q: got %d obs, %d errs (%+v)", val, len(r.Observations), r.DecodeErrors, r.FirstDecodeErr)
		}
		if o := r.Observations[0]; o.Field != LACPSelected || o.Bool || o.Delete {
			t.Errorf("%q = %+v, want selected=false", val, o)
		}
	}
}

func TestNormalize_lacpSelectedUnknownString_stillCountsADecodeError(t *testing.T) {
	r := Normalize("lf1", lacpSelectedUpdate("bogus"), recv)
	if r.DecodeErrors != 1 || len(r.Observations) != 0 || r.FirstDecodeErr.Field != LACPSelected {
		t.Fatalf("got %d obs, %d errs, detail %+v; want 0 obs, 1 err on lacp_selected", len(r.Observations), r.DecodeErrors, r.FirstDecodeErr)
	}
}
