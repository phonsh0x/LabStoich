package main

import (
	"bytes"
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStaticContract(t *testing.T) {
	site, err := loadSite()
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range []struct {
		method, target, host string
		status               int
	}{
		{"GET", "/", authority, 200},
		{"HEAD", "/?mode=offline", authority, 200},
		{"GET", "/licenses/", authority, 200},
		{"GET", "/", "example.invalid", 400},
		{"POST", "/", authority, 405},
		{"GET", "/package.json", authority, 404},
		{"GET", "/assets/", authority, 404},
	} {
		request := httptest.NewRequest(row.method, row.target, nil)
		request.Host = row.host
		result := httptest.NewRecorder()
		site.ServeHTTP(result, request)
		if result.Code != row.status || result.Header().Get("Content-Security-Policy") != csp {
			t.Fatalf("%s %s: status %d", row.method, row.target, result.Code)
		}
		if row.method == "HEAD" && (result.Body.Len() != 0 || result.Header().Get(appHeader) != site.stamp) {
			t.Fatal("HEAD must identify the app and omit its body")
		}
	}
}

func TestStartupRequestsBrowserAfterBindAndCancels(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var output bytes.Buffer
	var calls int
	err := run(ctx, false, &output, func(url string) error {
		calls++
		defer cancel()
		if url != origin || !siblingReady(ctx, mustStamp(t)) {
			t.Error("expected the fixed, ready origin", url)
		}
		if siblingReady(ctx, "unrelated") {
			t.Error("a response with a different app identity must not be accepted")
		}
		return fmt.Errorf("synthetic browser association failure")
	})
	if err != nil || calls != 1 || !strings.Contains(output.String(), origin) {
		t.Fatalf("startup err=%v, calls=%d, output=%s", err, calls, output.String())
	}
	if !strings.Contains(output.String(), "请手动访问") {
		t.Fatal("browser dispatch errors should leave a manual URL")
	}
}

func mustStamp(t *testing.T) string {
	t.Helper()
	site, err := loadSite()
	if err != nil {
		t.Fatal(err)
	}
	return site.stamp
}
