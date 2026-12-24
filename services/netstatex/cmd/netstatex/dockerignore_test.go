package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func patternLines(t *testing.T, name string) []string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", name))
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, l := range strings.Split(string(b), "\n") {
		if l = strings.TrimSpace(l); l != "" && !strings.HasPrefix(l, "#") {
			out = append(out, l)
		}
	}
	return out
}

// dockerPattern turns a .gitignore pattern into the .dockerignore pattern that
// excludes the same paths: Docker anchors every pattern at the context root, so
// a gitignore pattern without a leading or inner slash needs "**/" to keep
// matching at any depth.
func dockerPattern(p string) string {
	p = strings.TrimSuffix(p, "/")
	if strings.HasPrefix(p, "/") {
		return strings.TrimPrefix(p, "/")
	}
	if strings.Contains(p, "/") {
		return p
	}
	return "**/" + p
}

// Everything git keeps out of the repository (local secrets, the operator's
// working config, unsanitized captures) must also stay out of the build context:
// `COPY . .` would otherwise put it in the build-stage layer and cache.
func TestDockerignore_CoversGitignore_ExcludesLocalSecrets(t *testing.T) {
	have := map[string]bool{}
	for _, p := range patternLines(t, ".dockerignore") {
		have[p] = true
	}
	for _, p := range patternLines(t, ".gitignore") {
		if want := dockerPattern(p); !have[want] {
			t.Errorf(".dockerignore lacks %q (from .gitignore %q)", want, p)
		}
	}
}

func TestDockerPattern(t *testing.T) {
	for in, want := range map[string]string{
		"/netstatex.yaml": "netstatex.yaml",
		"*.secret":        "**/*.secret",
		".pwd":            "**/.pwd",
		".idea/":          "**/.idea",
	} {
		if got := dockerPattern(in); got != want {
			t.Errorf("dockerPattern(%q) = %q, want %q", in, got, want)
		}
	}
}
