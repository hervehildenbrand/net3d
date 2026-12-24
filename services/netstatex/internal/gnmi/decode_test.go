package gnmi

import (
	"encoding/base64"
	"errors"
	"math"
	"slices"
	"strconv"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

func uintVal(v uint64) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: v}}
}
func intVal(v int64) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: v}}
}
func strVal(s string) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: s}}
}
func boolVal(b bool) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: b}}
}
func ietf(s string) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte(s)}}
}
func jsonVal(s string) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(s)}}
}
func leaflistVal(elems ...*gnmipb.TypedValue) *gnmipb.TypedValue {
	return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_LeaflistVal{LeaflistVal: &gnmipb.ScalarArray{Element: elems}}}
}

func TestUint_acceptsEveryEncodingUsedByVendors(t *testing.T) {
	cases := map[string]struct {
		tv   *gnmipb.TypedValue
		want uint64
	}{
		"uintVal (EOS subscribe)":        {uintVal(762114604), 762114604},
		"json_ietf quoted (EOS get)":     {ietf(`"762114604"`), 762114604},
		"json_ietf number":               {ietf(`762114604`), 762114604},
		"json number":                    {jsonVal(`42`), 42},
		"intVal non-negative":            {intVal(7), 7},
		"json_ietf max uint64 exact":     {ietf(`"18446744073709551615"`), math.MaxUint64},
		"json_ietf above 2^53 exact":     {ietf(`9007199254740993`), 9007199254740993},
		"stringVal numeric (odd vendor)": {strVal("123"), 123},
	}
	for name, c := range cases {
		got, err := Uint(c.tv)
		if err != nil || got != c.want {
			t.Errorf("%s: Uint = %d, %v; want %d", name, got, err, c.want)
		}
	}
}

func TestUint_rejectsNonCounters(t *testing.T) {
	for name, tv := range map[string]*gnmipb.TypedValue{
		"negative intVal":  intVal(-1),
		"json_ietf object": ietf(`{"in-octets":"1"}`),
		"json_ietf float":  ietf(`1.5`),
		"bool":             boolVal(true),
		"string text":      strVal("UP"),
		"nil":              nil,
	} {
		if _, err := Uint(tv); err == nil {
			t.Errorf("%s: want error", name)
		}
	}
}

func TestString_stripsJSONQuotesAndKeepsIdentityrefPrefix(t *testing.T) {
	cases := map[string]struct {
		tv   *gnmipb.TypedValue
		want string
	}{
		"stringVal":              {strVal("UP"), "UP"},
		"identityref w/ prefix":  {strVal("openconfig-if-ethernet:SPEED_1GB"), "openconfig-if-ethernet:SPEED_1GB"},
		"json_ietf string":       {ietf(`"NOT_PRESENT"`), "NOT_PRESENT"},
		"json_ietf number":       {ietf(`3`), "3"},
		"uintVal (lldp id)":      {uintVal(3), "3"},
		"json_ietf escaped text": {ietf(`"line1\nline2"`), "line1\nline2"},
	}
	for name, c := range cases {
		got, err := String(c.tv)
		if err != nil || got != c.want {
			t.Errorf("%s: String = %q, %v; want %q", name, got, err, c.want)
		}
	}
	if _, err := String(ietf(`{"a":1}`)); err == nil {
		t.Error("object: want error")
	}
	if _, err := String(nil); err == nil {
		t.Error("nil: want error")
	}
}

func TestStrings_leaflistJSONArrayAndScalar(t *testing.T) {
	cases := map[string]struct {
		tv   *gnmipb.TypedValue
		want []string
	}{
		"proto leaflist (Junos)": {leaflistVal(strVal("49.0002"), strVal("49.0001")), []string{"49.0002", "49.0001"}},
		"json_ietf array (EOS)":  {ietf(`["Unicast","IPV6-Unicast"]`), []string{"Unicast", "IPV6-Unicast"}},
		"scalar is one-element":  {strVal("x"), []string{"x"}},
	}
	for name, c := range cases {
		got, err := Strings(c.tv)
		if err != nil || !slices.Equal(got, c.want) {
			t.Errorf("%s: Strings = %v, %v; want %v", name, got, err, c.want)
		}
	}
	if _, err := Strings(ietf(`{"a":1}`)); err == nil {
		t.Error("json_ietf object: want error")
	}
}

func TestStripPrefix(t *testing.T) {
	if got := StripPrefix("openconfig-if-ethernet:SPEED_1GB"); got != "SPEED_1GB" {
		t.Errorf("got %q", got)
	}
	if got := StripPrefix("SPEED_10GB"); got != "SPEED_10GB" {
		t.Errorf("got %q", got)
	}
}

func TestFloat_everyNumericEncoding(t *testing.T) {
	dec := &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DecimalVal{DecimalVal: &gnmipb.Decimal64{Digits: -3012, Precision: 2}}} //nolint:staticcheck // devices still send it
	dbl := &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: -30.12}}
	flt := &gnmipb.TypedValue{Value: &gnmipb.TypedValue_FloatVal{FloatVal: 3.5}} //nolint:staticcheck // devices still send it
	cases := map[string]struct {
		in   *gnmipb.TypedValue
		want float64
	}{
		"decimal64": {dec, -30.12}, "double": {dbl, -30.12}, "float": {flt, 3.5},
		"uint": {uintVal(3), 3}, "int": {intVal(-3), -3}, "string": {strVal("-30.0"), -30},
		"json_ietf quoted": {ietf(`"-30.0"`), -30}, "json number": {jsonVal(`3.3`), 3.3},
	}
	for name, tc := range cases {
		got, err := Float(tc.in)
		if err != nil || math.Abs(got-tc.want) > 1e-9 {
			t.Errorf("%s: got %v, %v; want %v", name, got, err, tc.want)
		}
	}
	for name, bad := range map[string]*gnmipb.TypedValue{"bool": boolVal(true), "text": strVal("dark"), "object": ietf(`{}`)} {
		if _, err := Float(bad); err == nil {
			t.Errorf("%s: want error", name)
		}
	}
}

func TestFloat_rejectsNonFiniteProtoValues(t *testing.T) {
	cases := map[string]*gnmipb.TypedValue{
		"double NaN":  {Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: math.NaN()}},
		"double +Inf": {Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: math.Inf(1)}},
		"double -Inf": {Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: math.Inf(-1)}},
		"float NaN":   {Value: &gnmipb.TypedValue_FloatVal{FloatVal: float32(math.NaN())}},                              //nolint:staticcheck // devices still send it
		"float +Inf":  {Value: &gnmipb.TypedValue_FloatVal{FloatVal: float32(math.Inf(1))}},                             //nolint:staticcheck // devices still send it
		"float -Inf":  {Value: &gnmipb.TypedValue_FloatVal{FloatVal: float32(math.Inf(-1))}},                            //nolint:staticcheck // devices still send it
		"decimal Inf": {Value: &gnmipb.TypedValue_DecimalVal{DecimalVal: &gnmipb.Decimal64{Digits: 1, Precision: 400}}}, //nolint:staticcheck // devices still send it
	}
	for name, tv := range cases {
		if got, err := Float(tv); err == nil {
			t.Errorf("%s: Float = %v, want non-finite error", name, got)
		}
	}
}

func TestFloat_NonFinite_ReturnsSentinel(t *testing.T) {
	nonFinite := map[string]*gnmipb.TypedValue{
		"double -Inf":         {Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: math.Inf(-1)}},
		"float +Inf":          {Value: &gnmipb.TypedValue_FloatVal{FloatVal: float32(math.Inf(1))}}, //nolint:staticcheck // devices still send it
		"double NaN":          {Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: math.NaN()}},
		"string -Inf":         strVal("-Inf"),
		"json_ietf -Infinity": ietf(`"-Infinity"`),
		"ieeefloat32 -Inf":    {Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{0xff, 0x80, 0x00, 0x00}}},
	}
	for name, tv := range nonFinite {
		_, err := Float(tv)
		if !errors.Is(err, ErrNonFiniteFloat) {
			t.Errorf("%s: err = %v, want errors.Is(ErrNonFiniteFloat)", name, err)
		}
	}
	malformed := map[string]*gnmipb.TypedValue{
		"string abc":       strVal("abc"),
		"json_ietf string": ietf(`"not-a-number"`),
		"string overflow":  strVal("1e500"),
	}
	for name, tv := range malformed {
		_, err := Float(tv)
		if err == nil {
			t.Errorf("%s: want error", name)
		}
		if errors.Is(err, ErrNonFiniteFloat) {
			t.Errorf("%s: err = %v, must not match ErrNonFiniteFloat", name, err)
		}
	}
}

func TestFloat_ieeeFloat32BytesVal(t *testing.T) {
	fromB64 := func(s string) *gnmipb.TypedValue {
		b, err := base64.StdEncoding.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: b}}
	}
	cases := map[string]struct {
		in   *gnmipb.TypedValue
		want float64
		tol  float64
	}{
		"eos psu capacity 500W":    {fromB64("Q/oAAA=="), 500.0, 1e-6},
		"ptx psu capacity 3000W":   {fromB64("RTuAAA=="), 3000.0, 1e-6},
		"ptx psu output ~362.265W": {fromB64("Q7Uh6A=="), 362.2649, 1e-3},
		"zero":                     {&gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{0, 0, 0, 0}}}, 0.0, 1e-9},
	}
	for name, tc := range cases {
		got, err := Float(tc.in)
		if err != nil || math.Abs(got-tc.want) > tc.tol {
			t.Errorf("%s: Float = %v, %v; want %v", name, got, err, tc.want)
		}
	}
	bad := map[string][]byte{
		"empty":    {},
		"short 2B": {0x43, 0xfa},
		"long 8B":  {0, 0, 0, 0, 0, 0, 0, 0},
		"NaN":      {0x7f, 0xc0, 0x00, 0x00},
		"+Inf":     {0x7f, 0x80, 0x00, 0x00},
		"-Inf":     {0xff, 0x80, 0x00, 0x00},
	}
	for name, raw := range bad {
		tv := &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: raw}}
		if _, err := Float(tv); err == nil {
			t.Errorf("%s: want error for invalid ieeefloat32 bytes", name)
		}
	}
}

func TestBool_everyEncoding(t *testing.T) {
	for name, tc := range map[string]struct {
		in   *gnmipb.TypedValue
		want bool
	}{"bool": {boolVal(true), true}, "json": {ietf(`false`), false}, "string": {strVal("true"), true}} {
		if got, err := Bool(tc.in); err != nil || got != tc.want {
			t.Errorf("%s: got %v, %v", name, got, err)
		}
	}
	for name, bad := range map[string]*gnmipb.TypedValue{"uint": uintVal(1), "text": strVal("yes")} {
		if _, err := Bool(bad); err == nil {
			t.Errorf("%s: want error", name)
		}
	}
}

func TestFloat_nonFiniteNativeValue_isAnError(t *testing.T) {
	for _, f := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		for name, tv := range map[string]*gnmipb.TypedValue{
			"double":  {Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: f}},
			"float":   {Value: &gnmipb.TypedValue_FloatVal{FloatVal: float32(f)}}, //nolint:staticcheck // devices still send it
			"string":  strVal(strconv.FormatFloat(f, 'g', -1, 64)),
			"decimal": {Value: &gnmipb.TypedValue_DecimalVal{DecimalVal: &gnmipb.Decimal64{Digits: 1, Precision: math.MaxUint32}}}, //nolint:staticcheck // devices still send it
		} {
			got, err := Float(tv)
			if name == "decimal" {
				if math.IsNaN(got) || math.IsInf(got, 0) {
					t.Errorf("Float(%s) = %v, want a finite value or an error", name, got)
				}
				continue
			}
			if err == nil {
				t.Errorf("Float(%s %v) = %v, want an error", name, f, got)
			}
		}
	}
}
