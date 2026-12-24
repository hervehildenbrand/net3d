package gnmi

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

// ErrNonFiniteFloat is returned (wrapped) by Float when a decimal leaf carries
// NaN, +Inf, or -Inf — for example, a dark optical fiber lane reporting -Inf dBm.
var ErrNonFiniteFloat = errors.New("gnmi: non-finite decimal value")

// Decode failure kinds, matched with errors.Is; they do not change the message.
var (
	ErrNegative      = errors.New("gnmi: negative counter")
	ErrParseUint     = errors.New("gnmi: unparsable unsigned integer")
	ErrParseFloat    = errors.New("gnmi: unparsable decimal")
	ErrJSONContainer = errors.New("gnmi: JSON container, not a scalar")
	ErrTypeMismatch  = errors.New("gnmi: wrong value type")
)

type kindError struct{ err, kind error }

func (e kindError) Error() string   { return e.err.Error() }
func (e kindError) Unwrap() []error { return []error{e.err, e.kind} }

func errKind(kind error, format string, args ...any) error {
	return kindError{fmt.Errorf(format, args...), kind}
}

// Uint decodes a counter. It accepts the native uint/int values that EOS streams,
// the JSON/JSON_IETF forms (RFC 7951 quotes uint64 as a string) and a numeric
// string, and refuses anything that is not an exact non-negative integer.
// Numbers are never routed through float64, so counters above 2^53 stay exact.
func Uint(tv *gnmipb.TypedValue) (uint64, error) {
	switch v := tv.GetValue().(type) {
	case *gnmipb.TypedValue_UintVal:
		return v.UintVal, nil
	case *gnmipb.TypedValue_IntVal:
		if v.IntVal < 0 {
			return 0, errKind(ErrNegative, "gnmi: negative value %d is not a counter", v.IntVal)
		}
		return uint64(v.IntVal), nil
	case *gnmipb.TypedValue_StringVal:
		return parseUint(v.StringVal)
	case *gnmipb.TypedValue_JsonIetfVal:
		return parseUint(strings.TrimSpace(string(v.JsonIetfVal)))
	case *gnmipb.TypedValue_JsonVal:
		return parseUint(strings.TrimSpace(string(v.JsonVal)))
	}
	return 0, errKind(ErrTypeMismatch, "gnmi: %T is not a counter value", tv.GetValue())
}

func parseUint(s string) (uint64, error) {
	u, err := strconv.ParseUint(strings.Trim(s, `"`), 10, 64)
	if err != nil {
		return 0, errKind(ErrParseUint, "gnmi: %q is not an unsigned integer", s)
	}
	return u, nil
}

// String decodes a scalar leaf as text: enums, identityrefs (prefix kept, see
// StripPrefix), names, and numbers or booleans rendered in decimal/true/false.
func String(tv *gnmipb.TypedValue) (string, error) {
	switch v := tv.GetValue().(type) {
	case *gnmipb.TypedValue_StringVal:
		return v.StringVal, nil
	case *gnmipb.TypedValue_UintVal:
		return strconv.FormatUint(v.UintVal, 10), nil
	case *gnmipb.TypedValue_IntVal:
		return strconv.FormatInt(v.IntVal, 10), nil
	case *gnmipb.TypedValue_BoolVal:
		return strconv.FormatBool(v.BoolVal), nil
	case *gnmipb.TypedValue_JsonIetfVal:
		return jsonScalar(v.JsonIetfVal)
	case *gnmipb.TypedValue_JsonVal:
		return jsonScalar(v.JsonVal)
	}
	return "", errKind(ErrTypeMismatch, "gnmi: %T is not a string value", tv.GetValue())
}

func jsonScalar(b []byte) (string, error) {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var x any
	if err := dec.Decode(&x); err != nil {
		return "", fmt.Errorf("gnmi: invalid JSON value %q: %w", b, err)
	}
	switch v := x.(type) {
	case string:
		return v, nil
	case json.Number:
		return v.String(), nil
	case bool:
		return strconv.FormatBool(v), nil
	}
	return "", errKind(ErrJSONContainer, "gnmi: JSON value %s is a container, not a scalar", bytes.TrimSpace(b))
}

// Strings decodes a leaf-list: a proto LeaflistVal (Junos), or a JSON/JSON_IETF
// array (EOS). A scalar is a one-element list.
func Strings(tv *gnmipb.TypedValue) ([]string, error) {
	var elems []*gnmipb.TypedValue
	switch v := tv.GetValue().(type) {
	case *gnmipb.TypedValue_LeaflistVal:
		elems = v.LeaflistVal.GetElement()
	case *gnmipb.TypedValue_JsonIetfVal:
		return jsonStrings(v.JsonIetfVal)
	case *gnmipb.TypedValue_JsonVal:
		return jsonStrings(v.JsonVal)
	default:
		elems = []*gnmipb.TypedValue{tv}
	}
	out := make([]string, 0, len(elems))
	for _, e := range elems {
		s, err := String(e)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, nil
}

func jsonStrings(b []byte) ([]string, error) {
	var arr []json.RawMessage
	if json.Unmarshal(b, &arr) != nil {
		s, err := jsonScalar(b)
		if err != nil {
			return nil, err
		}
		return []string{s}, nil
	}
	out := make([]string, 0, len(arr))
	for _, e := range arr {
		s, err := jsonScalar(e)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, nil
}

// StripPrefix removes a YANG module prefix from an identityref or enum value:
// "openconfig-if-ethernet:SPEED_1GB" → "SPEED_1GB". Apply it to enum leaves only;
// free-text leaves such as MAC addresses legitimately contain colons.
func StripPrefix(s string) string {
	if i := strings.IndexByte(s, ':'); i >= 0 {
		return s[i+1:]
	}
	return s
}

// Float decodes a decimal leaf: optical power, bias current, voltage. It takes
// the deprecated Decimal64 that devices still send, double, float, the integer
// forms, and a decimal string, which is how JSON_IETF carries decimal64.
// NaN and the infinities are ErrNonFiniteFloat in every encoding: JSON cannot carry
// them, so one kept in the state would fail the whole fleet's answer.
func Float(tv *gnmipb.TypedValue) (float64, error) {
	var f float64
	switch v := tv.GetValue().(type) {
	case *gnmipb.TypedValue_DoubleVal:
		f = v.DoubleVal
	case *gnmipb.TypedValue_FloatVal:
		f = float64(v.FloatVal) //nolint:staticcheck // devices still send it
	case *gnmipb.TypedValue_BytesVal:
		// OpenConfig oc-types:ieeefloat32 is encoded as 4-byte IEEE-754 big-endian
		// (EOS 4.34 and Junos Evolved 24.4 send PSU capacity/power/voltage this way).
		if len(v.BytesVal) != 4 {
			return 0, fmt.Errorf("gnmi: ieeefloat32 bytes length %d, want 4", len(v.BytesVal))
		}
		f = float64(math.Float32frombits(binary.BigEndian.Uint32(v.BytesVal)))
	case *gnmipb.TypedValue_DecimalVal:
		scale := math.Pow10(int(v.DecimalVal.GetPrecision())) //nolint:staticcheck // devices still send it
		if scale == 0 || math.IsInf(scale, 0) {
			return 0, fmt.Errorf("gnmi: decimal64 precision %d is not finite", v.DecimalVal.GetPrecision()) //nolint:staticcheck // devices still send it
		}
		f = float64(v.DecimalVal.GetDigits()) / scale //nolint:staticcheck // devices still send it
	case *gnmipb.TypedValue_UintVal:
		f = float64(v.UintVal)
	case *gnmipb.TypedValue_IntVal:
		f = float64(v.IntVal)
	case *gnmipb.TypedValue_StringVal:
		return parseFloat(v.StringVal)
	case *gnmipb.TypedValue_JsonIetfVal:
		return parseFloat(strings.TrimSpace(string(v.JsonIetfVal)))
	case *gnmipb.TypedValue_JsonVal:
		return parseFloat(strings.TrimSpace(string(v.JsonVal)))
	default:
		return 0, errKind(ErrTypeMismatch, "gnmi: %T is not a decimal value", tv.GetValue())
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, fmt.Errorf("%w: %v", ErrNonFiniteFloat, f)
	}
	return f, nil
}

func parseFloat(s string) (float64, error) {
	f, err := strconv.ParseFloat(strings.Trim(s, `"`), 64)
	if err != nil {
		return 0, errKind(ErrParseFloat, "gnmi: %q is not a decimal number", s)
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, fmt.Errorf("%w: %v", ErrNonFiniteFloat, f)
	}
	return f, nil
}

// Bool decodes a boolean leaf in its native, JSON and string forms.
func Bool(tv *gnmipb.TypedValue) (bool, error) {
	switch v := tv.GetValue().(type) {
	case *gnmipb.TypedValue_BoolVal:
		return v.BoolVal, nil
	case *gnmipb.TypedValue_StringVal:
		return strconv.ParseBool(v.StringVal)
	case *gnmipb.TypedValue_JsonIetfVal:
		return strconv.ParseBool(strings.Trim(strings.TrimSpace(string(v.JsonIetfVal)), `"`))
	case *gnmipb.TypedValue_JsonVal:
		return strconv.ParseBool(strings.Trim(strings.TrimSpace(string(v.JsonVal)), `"`))
	}
	return false, errKind(ErrTypeMismatch, "gnmi: %T is not a boolean value", tv.GetValue())
}
