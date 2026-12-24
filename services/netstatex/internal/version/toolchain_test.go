package version

import (
	"os"
	"regexp"
	"testing"
)

// govulncheck runs under the go.mod toolchain, so the release image must build
// with that exact Go release or the scan says nothing about what ships.
func TestDockerfile_builderMatchesGoModToolchain(t *testing.T) {
	gomod, err := os.ReadFile("../../go.mod")
	if err != nil {
		t.Fatal(err)
	}
	dockerfile, err := os.ReadFile("../../Dockerfile")
	if err != nil {
		t.Fatal(err)
	}
	tc := regexp.MustCompile(`(?m)^toolchain go(\d+\.\d+\.\d+)$`).FindSubmatch(gomod)
	if tc == nil {
		t.Fatal("go.mod has no exact toolchain directive (toolchain goX.Y.Z)")
	}
	from := regexp.MustCompile(`(?m)^FROM golang:(\S+?)-alpine\b`).FindSubmatch(dockerfile)
	if from == nil {
		t.Fatal("Dockerfile has no golang:<version>-alpine builder stage")
	}
	if string(from[1]) != string(tc[1]) {
		t.Errorf("Dockerfile builder golang:%s-alpine, go.mod toolchain go%s: pin both to the same release", from[1], tc[1])
	}
}
