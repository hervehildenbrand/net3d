package version

import (
	"strings"
	"testing"
)

func TestString_containsAllFields(t *testing.T) {
	s := String()
	for _, w := range []string{"netstatex dev", "commit none", "built unknown", "go1"} {
		if !strings.Contains(s, w) {
			t.Errorf("missing %q in %q", w, s)
		}
	}
}
