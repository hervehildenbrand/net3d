package semantic

import (
	"math"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

// EOS sends an unset temperature bound as an infinity: skipped, not a decode error.
func TestDecodeEOSTempThreshold_unsetBound_isSkippedInEveryEncoding(t *testing.T) {
	inf := math.Inf(-1)
	for name, tv := range map[string]*gnmipb.TypedValue{
		"double": {Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: inf}},
		"float":  {Value: &gnmipb.TypedValue_FloatVal{FloatVal: float32(inf)}}, //nolint:staticcheck // devices still send it
		"json":   {Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":"-Infinity"}`)}},
	} {
		if _, skip, err := decodeEOSTempThreshold(tv); !skip || err != nil {
			t.Errorf("%s: -Inf is not skipped: skip = %v, err = %v", name, skip, err)
		}
	}
	if v, skip, err := decodeEOSTempThreshold(&gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: 95}}); v != 95 || skip || err != nil {
		t.Errorf("95 = %v, %v, %v", v, skip, err)
	}
}
