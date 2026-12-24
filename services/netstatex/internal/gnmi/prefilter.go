package gnmi

import (
	"fmt"
	"sync"

	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/mem"
	"google.golang.org/protobuf/proto"
)

// prefilterCodec is gRPC's proto codec with Config.Prefilter run on the bytes
// of each received message.
type prefilterCodec struct {
	encoding.CodecV2 // the registered proto codec: Marshal
	filter           func(dst, msg []byte) ([]byte, bool)
}

// Name is empty on purpose: gRPC appends a forced codec's name to the request's
// content-type, and "application/grpc" must stay what the devices have always seen.
func (prefilterCodec) Name() string { return "" }

// maxPooledScratchCap bounds the capacity of buffers returned to scratch so a
// single large wire message never pins megabytes in sync.Pool after a burst.
const maxPooledScratchCap = 64 << 10

// scratch holds the buffers the filter writes into; proto.Unmarshal copies
// what it keeps, so a buffer is free again when Unmarshal returns.
var scratch = sync.Pool{New: func() any { return new([]byte) }}

// rawFrame is passed to ClientStream.RecvMsg on streams whose Handler
// implements RawHandler. prefilterCodec.Unmarshal transfers a reference-counted
// mem.Buffer holding the raw wire bytes without decoding; Session.subscribe
// invokes RawHandler.OnRawResponse first and only falls back to unmarshalBytes
// when it returns false.
type rawFrame struct {
	buf mem.Buffer
}

func (c prefilterCodec) Unmarshal(data mem.BufferSlice, v any) error {
	if rf, ok := v.(*rawFrame); ok {
		rf.buf = data.MaterializeToBuffer(mem.DefaultBufferPool())
		return nil
	}
	m, ok := v.(proto.Message)
	if !ok {
		return fmt.Errorf("gnmi: cannot decode into %T", v)
	}
	buf := data.MaterializeToBuffer(mem.DefaultBufferPool())
	defer buf.Free()
	return c.unmarshalBytes(buf.ReadOnlyData(), m)
}

func (c prefilterCodec) unmarshalBytes(raw []byte, m proto.Message) (err error) {
	if c.filter == nil {
		return proto.Unmarshal(raw, m)
	}
	dst := scratch.Get().(*[]byte)
	out, use := c.filter((*dst)[:0], raw)
	// A replacement that does not decode is the filter's fault, not the device's:
	// fall back to the message as received rather than fail the stream.
	if !use || proto.Unmarshal(out, m) != nil {
		err = proto.Unmarshal(raw, m)
	}
	if cap(out) <= maxPooledScratchCap {
		*dst = out[:0]
		scratch.Put(dst)
	}
	return err
}
