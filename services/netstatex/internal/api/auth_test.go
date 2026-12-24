package api

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRequireBearer(t *testing.T) {
	h := RequireBearer("s3cret", nil, NewREST(fixtureStore(), "1", nil, nil))
	do := func(path, auth string) (int, string, http.Header) {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String(), rec.Header()
	}
	if code, body, hdr := do("/api/v1/health", ""); code != 401 || !strings.Contains(body, `"UNAUTHORIZED"`) || hdr.Get("WWW-Authenticate") != "Bearer" || !strings.HasPrefix(hdr.Get("Content-Type"), "application/json") {
		t.Fatalf("no token: %d %s %v", code, body, hdr)
	}
	for _, bad := range []string{"Bearer wrong", "Bearer s3cre", "Bearer s3cret2", "Basic czNjcmV0", "s3cret"} {
		if code, _, _ := do("/api/v1/health", bad); code != 401 {
			t.Errorf("%q accepted", bad)
		}
	}
	if code, _, _ := do("/api/v1/health", "Bearer s3cret"); code != 200 {
		t.Fatalf("right token rejected: %d", code)
	}
	if code, _, _ := do("/api/v1/health", "bearer s3cret"); code != 200 {
		t.Fatalf("scheme is case-insensitive per RFC 9110: %d", code)
	}
	if code, _, _ := do("/ready", ""); code == 401 {
		t.Fatal("/ready must not need a token")
	}
	if code, _, _ := do("/api/v1/nope", "Bearer s3cret"); code != 404 {
		t.Fatalf("authenticated 404 must reach the mux: %d", code)
	}
}

func TestRequireBearer_emptyTokenDeniesAll(t *testing.T) {
	h := RequireBearer("", nil, NewREST(fixtureStore(), "1", nil, nil))
	do := func(path, auth string) (int, string, http.Header) {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String(), rec.Header()
	}
	if code, _, _ := do("/api/v1/health", "Bearer"); code != 401 {
		t.Errorf("Bearer without credential accepted: %d", code)
	}
	if code, _, _ := do("/api/v1/health", "Bearer "); code != 401 {
		t.Errorf("Bearer with trailing space accepted: %d", code)
	}
	if code, _, _ := do("/api/v1/health", "Bearer x"); code != 401 {
		t.Errorf("Bearer x accepted when configured token is empty: %d", code)
	}
	if code, _, _ := do("/ready", ""); code == 401 {
		t.Fatal("/ready must not need a token")
	}
}

func TestRequireBearer_rejectionLoggedAtDebugWithoutTheToken(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	h := RequireBearer("s3cret", log, NewREST(fixtureStore(), "1", nil, nil))
	do := func(auth string) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		req.Header.Set("Authorization", auth)
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
	do("Bearer wrong-token")
	out := buf.String()
	if !strings.Contains(out, "level=DEBUG") || !strings.Contains(out, "auth_reject") || !strings.Contains(out, "/api/v1/health") {
		t.Fatalf("rejection not logged at debug with its path: %q", out)
	}
	if strings.Contains(out, "wrong-token") || strings.Contains(out, "s3cret") {
		t.Fatalf("a token reached the log: %q", out)
	}
	buf.Reset()
	do("Bearer s3cret")
	if buf.Len() != 0 {
		t.Fatalf("accepted request logged: %q", buf.String())
	}
}
