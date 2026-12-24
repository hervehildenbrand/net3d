package api

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Encoding straight into the response once answered 200 with an empty body.
func TestWriteJSON_unencodableValue_isA500WithAnErrorBody(t *testing.T) {
	rec := httptest.NewRecorder()
	writeJSON(rec, http.StatusOK, map[string]float64{"rx": math.NaN()})
	var e ErrorDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil || rec.Code != http.StatusInternalServerError || e.Error.Code != "INTERNAL_ERROR" {
		t.Errorf("status = %d, body = %q (%v); want 500 with an error object", rec.Code, rec.Body, err)
	}
}
