package semantic

import (
	"go/ast"
	"go/parser"
	"go/token"
	"strconv"
	"testing"
	"unsafe"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func declaredFieldConstants(t *testing.T) map[string]Field {
	t.Helper()
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "fields.go", nil, 0)
	if err != nil {
		t.Fatalf("parse fields.go: %v", err)
	}
	out := map[string]Field{}
	for _, decl := range file.Decls {
		gen, ok := decl.(*ast.GenDecl)
		if !ok || gen.Tok != token.CONST {
			continue
		}
		var curType string
		for _, s := range gen.Specs {
			vs, ok := s.(*ast.ValueSpec)
			if !ok {
				continue
			}
			if id, ok := vs.Type.(*ast.Ident); ok {
				curType = id.Name
			}
			if curType != "Field" {
				continue
			}
			for i, name := range vs.Names {
				if i >= len(vs.Values) {
					continue
				}
				lit, ok := vs.Values[i].(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					continue
				}
				val, err := strconv.Unquote(lit.Value)
				if err != nil {
					t.Fatalf("unquote %s: %v", name.Name, err)
				}
				out[name.Name] = Field(val)
			}
		}
	}
	if len(out) == 0 {
		t.Fatal("parsed 0 Field constants from fields.go")
	}
	return out
}

func TestFieldSpec_everyFieldConstantRegistered(t *testing.T) {
	declared := declaredFieldConstants(t)
	if len(declared) < 100 {
		t.Fatalf("expected >100 Field constants, found %d", len(declared))
	}

	seenValues := map[Field]string{}
	for constName, f := range declared {
		if prev, dup := seenValues[f]; dup {
			t.Errorf("duplicate Field value %q on %s and %s", f, prev, constName)
		}
		seenValues[f] = constName

		spec, ok := LookupField(f)
		if !ok {
			t.Errorf("Field constant %s (%q) is not registered in fieldSpecs", constName, f)
			continue
		}
		if _, valid := ValidDomain(string(spec.Domain)); !valid {
			t.Errorf("Field %s (%q) has invalid domain %q", constName, f, spec.Domain)
		}
		if spec.DeleteTarget != nil && *spec.DeleteTarget != "" {
			if _, ok := LookupField(*spec.DeleteTarget); !ok {
				t.Errorf("Field %s (%q) DeleteTarget %q is not registered", constName, f, *spec.DeleteTarget)
			}
		}
		if got, want := f.IsCounter(), spec.Kind == KindCounter; got != want {
			t.Errorf("Field %s (%q) IsCounter()=%v, want %v", constName, f, got, want)
		}
	}

	if _, ok := LookupField(Field("nonexistent_field")); ok {
		t.Error("LookupField accepted unregistered field")
	}

	domains := AllDomains()
	if len(domains) != 18 {
		t.Fatalf("len(AllDomains()) = %d, want 18", len(domains))
	}
	seenDomains := map[Domain]bool{}
	for _, d := range domains {
		if seenDomains[d] {
			t.Errorf("duplicate domain %q in AllDomains()", d)
		}
		seenDomains[d] = true
		got, ok := ValidDomain(string(d))
		if !ok || got != d {
			t.Errorf("ValidDomain(%q) = (%q, %v), want (%q, true)", d, got, ok, d)
		}
	}
	// Mutating the returned slice must not affect subsequent AllDomains calls.
	orig := domains[0]
	domains[0] = Domain("mutated")
	if AllDomains()[0] != orig {
		t.Error("AllDomains() returned a shared backing slice")
	}

	for _, bad := range []string{"", "bogus", "INTERFACE", "bgp "} {
		if got, ok := ValidDomain(bad); ok || got != "" {
			t.Errorf("ValidDomain(%q) = (%q, %v), want (\"\", false)", bad, got, ok)
		}
	}
}

func TestObservation_hotPathSizeBounded(t *testing.T) {
	sz := unsafe.Sizeof(Observation{})
	t.Logf("unsafe.Sizeof(Observation{}) = %d bytes", sz)
	if sz > 208 {
		t.Fatalf("unsafe.Sizeof(Observation{}) = %d bytes, want <= 208", sz)
	}

	// Nil Extra must default Channel to -1 so it never collides with optical lane 0.
	var zero Observation
	if sc := zero.Scope(); sc.Channel != -1 || sc.ByInterface || sc.Level != 0 || sc.NetworkInstance != "" {
		t.Fatalf("zero Observation.Scope() = %+v, want Channel=-1 and zero other fields", sc)
	}
	lane0 := Observation{Extra: &Scope{Channel: 0}}
	if sc := lane0.Scope(); sc.Channel != 0 {
		t.Fatalf("lane 0 Scope().Channel = %d, want 0", sc.Channel)
	}

	// Hot counter observations must leave Extra == nil (zero heap alloc for Scope).
	n := &gnmipb.Notification{
		Timestamp: 1_000_000_000,
		Prefix:    gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters"),
	}
	for i, leaf := range decodeEightLeaves {
		n.Update = append(n.Update, &gnmipb.Update{
			Path: gnmitest.Path(leaf),
			Val:  gnmitest.Uint(uint64(100 + i)),
		})
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
	r := Normalize("leaf01", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 8 {
		t.Fatalf("Normalize counters = %d obs, %d errs", len(r.Observations), r.DecodeErrors)
	}
	for i, o := range r.Observations {
		if o.Extra != nil {
			t.Errorf("counter obs[%d] (%s) has non-nil Extra: %+v", i, o.Field, o.Extra)
		}
	}

	// Extended state/counters and ethernet/state/counters leaves must also be
	// KindCounter and leave Extra == nil on the hot path.
	extFields := []Field{
		RxFCSErrors, RxUnicastPkts, TxUnicastPkts,
		RxMulticastPkts, TxMulticastPkts,
		RxBroadcastPkts, TxBroadcastPkts,
		RxPausePkts, TxPausePkts,
	}
	for _, f := range extFields {
		if !f.IsCounter() {
			t.Errorf("Field(%q).IsCounter() = false, want true", f)
		}
	}
	extN := &gnmipb.Notification{
		Timestamp: 1_000_000_000,
		Prefix:    gnmitest.Path("interfaces", "interface[name=Ethernet1]"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("state", "counters", "in-fcs-errors"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("state", "counters", "in-unicast-pkts"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("state", "counters", "out-unicast-pkts"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("state", "counters", "in-multicast-pkts"), Val: gnmitest.Uint(4)},
			{Path: gnmitest.Path("state", "counters", "out-multicast-pkts"), Val: gnmitest.Uint(5)},
			{Path: gnmitest.Path("state", "counters", "in-broadcast-pkts"), Val: gnmitest.Uint(6)},
			{Path: gnmitest.Path("state", "counters", "out-broadcast-pkts"), Val: gnmitest.Uint(7)},
			{Path: gnmitest.Path("state", "counters", "in-pause-pkts"), Val: gnmitest.Uint(8)},
			{Path: gnmitest.Path("state", "counters", "out-pause-pkts"), Val: gnmitest.Uint(9)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "in-mac-pause-frames"), Val: gnmitest.Uint(10)},
			{Path: gnmitest.Path("ethernet", "state", "counters", "out-mac-pause-frames"), Val: gnmitest.Uint(11)},
		},
	}
	er := Normalize("leaf01", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: extN}}, recv)
	if er.DecodeErrors != 0 || len(er.Observations) != 11 {
		t.Fatalf("Normalize extended counters = %d obs, %d errs, want 11 obs, 0 errs", len(er.Observations), er.DecodeErrors)
	}
	for i, o := range er.Observations {
		if o.Extra != nil {
			t.Errorf("extended counter obs[%d] (%s) has non-nil Extra: %+v", i, o.Field, o.Extra)
		}
	}
}

func TestRegistry_classifierAndNotificationNormalizer(t *testing.T) {
	const testField Field = "test_custom_leaf"
	const testRoot = "test-custom-root"
	const testOrigin = "test-custom-origin"
	const testNotifRoot = "test-custom-notif"

	t.Cleanup(func() {
		delete(fieldSpecs, testField)
		delete(rootClassifiers, testRoot)
		delete(originNormalizers, testOrigin)
		delete(rootNormalizers, testNotifRoot)
	})

	fieldSpecs[testField] = FieldSpec{Domain: DomainSystem, Kind: KindEnum}
	if spec, ok := LookupField(testField); !ok || spec.Kind != KindEnum || spec.Domain != DomainSystem {
		t.Fatalf("LookupField(%q) = (%+v, %v), want DomainSystem/KindEnum", testField, spec, ok)
	}

	RegisterClassifier(testRoot, func(elems []*gnmipb.PathElem) (Observation, bool) {
		if len(elems) == 2 && name(elems[1]) == "leaf" {
			return Observation{Domain: DomainSystem, Field: testField}, true
		}
		return Observation{}, false
	})

	resp := gnmitest.Update(42, gnmitest.Path(testRoot, "leaf"), gnmitest.Str("custom-mod:OK"))
	r := Normalize("dev1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 1 || r.Observations[0].Str != "OK" {
		t.Fatalf("custom classifier Normalize = %+v", r)
	}

	// Unregistered prefixed root must count all updates/deletes as unmapped without panicking.
	unregResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 42,
		Prefix:    gnmitest.Path("unregistered-root"),
		Update:    []*gnmipb.Update{{Path: gnmitest.Path("a"), Val: gnmitest.Str("v")}},
		Delete:    []*gnmipb.Path{gnmitest.Path("b")},
	}}}
	if ru := Normalize("dev1", unregResp, recv); ru.Unmapped != 2 || len(ru.Observations) != 0 {
		t.Fatalf("unregistered prefix Normalize = %+v, want Unmapped=2", ru)
	}

	RegisterNotificationNormalizer(testOrigin, testNotifRoot, func(base Observation, _ *gnmipb.Notification) (Result, bool) {
		base.Domain = DomainSystem
		base.Field = testField
		base.Str = "HANDLED"
		return Result{Observations: []Observation{base}}, true
	})

	// Match by prefix origin, by full-path update root, and by full-path delete root.
	byOrigin := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1,
		Prefix:    &gnmipb.Path{Origin: testOrigin},
	}}}
	byUpdateRoot := gnmitest.Update(1, gnmitest.Path(testNotifRoot, "x"), gnmitest.Str("v"))
	byDeleteRoot := gnmitest.Delete(1, gnmitest.Path(testNotifRoot, "x"))
	for label, req := range map[string]*gnmipb.SubscribeResponse{
		"origin":      byOrigin,
		"update_root": byUpdateRoot,
		"delete_root": byDeleteRoot,
	} {
		got := Normalize("dev1", req, recv)
		if len(got.Observations) != 1 || got.Observations[0].Str != "HANDLED" {
			t.Errorf("%s: got %+v, want HANDLED", label, got)
		}
	}

	// Registering a second normalizer on the same origin must chain in registration order instead of overwriting.
	const chainOrigin = "test.chain/origin"
	t.Cleanup(func() { delete(originNormalizers, chainOrigin) })
	RegisterNotificationNormalizer(chainOrigin, "", func(_ Observation, _ *gnmipb.Notification) (Result, bool) {
		return Result{}, false
	})
	RegisterNotificationNormalizer(chainOrigin, "", func(base Observation, _ *gnmipb.Notification) (Result, bool) {
		base.Domain = DomainSystem
		base.Field = testField
		base.Str = "SECOND"
		return Result{Observations: []Observation{base}}, true
	})
	chained := Normalize("dev1", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1,
		Prefix:    &gnmipb.Path{Origin: chainOrigin},
	}}}, recv)
	if len(chained.Observations) != 1 || chained.Observations[0].Str != "SECOND" {
		t.Fatalf("chained origin normalizer = %+v, want SECOND", chained)
	}
}

func TestFieldSpec_divisorScaling(t *testing.T) {
	const testScaledField Field = "test_scaled_float"
	const testUnscaledField Field = "test_unscaled_float"
	t.Cleanup(func() {
		delete(fieldSpecs, testScaledField)
		delete(fieldSpecs, testUnscaledField)
	})
	fieldSpecs[testScaledField] = FieldSpec{Domain: DomainNTP, Kind: KindFloat, Divisor: 1e9}
	fieldSpecs[testUnscaledField] = FieldSpec{Domain: DomainNTP, Kind: KindFloat}

	var scaled Observation
	if err := decodeSpec(&scaled, fieldSpecs[testScaledField], &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -154000}}); err != nil {
		t.Fatal("decodeSpec failed on scaled int64")
	}
	if scaled.Float != -0.000154 {
		t.Fatalf("scaled.Float = %g, want exact -0.000154", scaled.Float)
	}
	var unscaled Observation
	if err := decodeSpec(&unscaled, fieldSpecs[testUnscaledField], &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: 42}}); err != nil {
		t.Fatal("decodeSpec failed on unscaled int64")
	}
	if unscaled.Float != 42 {
		t.Fatalf("unscaled.Float = %g, want 42", unscaled.Float)
	}
}

func TestRegistry_bgpAndLSDBMetricsAndExpand(t *testing.T) {
	cases := []struct {
		name   string
		domain Domain
	}{
		{"bgp.neighbor", DomainBGP},
		{"bgp.peer_group", DomainBGP},
		{"lsdb.topology", DomainLSDB},
	}
	for _, tc := range cases {
		m, ok := Lookup(tc.name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", tc.name)
		}
		if m.Domain != tc.domain || m.Kind != "object" || m.Unit == "" || m.Description == "" {
			t.Fatalf("Lookup(%q) = %+v, want domain=%s kind=object with unit and description", tc.name, m, tc.domain)
		}
	}

	bgp, err := Expand([]string{"bgp.*"})
	if err != nil || len(bgp) != 2 || bgp[0] != "bgp.neighbor" || bgp[1] != "bgp.peer_group" {
		t.Fatalf("Expand(bgp.*) = (%v, %v), want ([bgp.neighbor bgp.peer_group], nil)", bgp, err)
	}
	lsdb, err := Expand([]string{"lsdb.*"})
	if err != nil || len(lsdb) != 1 || lsdb[0] != "lsdb.topology" {
		t.Fatalf("Expand(lsdb.*) = (%v, %v), want ([lsdb.topology], nil)", lsdb, err)
	}
}

func TestFieldSpec_tempThresholdFieldsRegistered(t *testing.T) {
	cases := []struct {
		field Field
		kind  ValueKind
	}{
		{CompTempDescription, KindString},
		{CompTempLowAlarmThreshold, KindFloat},
		{CompTempLowWarnThreshold, KindFloat},
		{CompTempHighWarnThreshold, KindFloat},
		{CompTempHighAlarmThreshold, KindFloat},
		{CompTempHighShutdownThreshold, KindFloat},
	}
	for _, tc := range cases {
		spec, ok := LookupField(tc.field)
		if !ok {
			t.Fatalf("LookupField(%q) = false, want true", tc.field)
		}
		if spec.Domain != DomainHardware || spec.Kind != tc.kind {
			t.Fatalf("LookupField(%q) = %+v, want DomainHardware/%v", tc.field, spec, tc.kind)
		}
	}
}
