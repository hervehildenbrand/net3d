package api

import (
	"crypto/subtle"
	"log/slog"
	"net/http"
	"strings"
)

// RequireBearer wraps next so that every request must carry
// "Authorization: Bearer <token>". /ready is exempt: the probe carries no
// credentials, and the exemption returns only the readiness payload:
// version and device counts, nothing per device. The comparison is
// constant-time. An empty token is never accepted, so RequireBearer("",
// next) denies every request except /ready. A rejection is logged at debug
// level with its path and peer, never the header: enough to find a
// misconfigured client, silent at the default level.
func RequireBearer(token string, log *slog.Logger, next http.Handler) http.Handler {
	if log == nil {
		log = slog.Default()
	}
	want := []byte(token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ready" {
			next.ServeHTTP(w, r)
			return
		}
		scheme, got, _ := strings.Cut(r.Header.Get("Authorization"), " ")
		got = strings.TrimSpace(got)
		if !strings.EqualFold(scheme, "Bearer") || got == "" || subtle.ConstantTimeCompare([]byte(got), want) != 1 {
			log.Debug("api request rejected", "event", "auth_reject", "path", r.URL.Path, "remote", r.RemoteAddr)
			w.Header().Set("WWW-Authenticate", "Bearer")
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "a bearer token is required (server.auth in the configuration)")
			return
		}
		next.ServeHTTP(w, r)
	})
}
