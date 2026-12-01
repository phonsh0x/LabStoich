package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

const (
	authority = "127.0.0.1:4173"
	origin    = "http://" + authority + "/"
	appHeader = "X-LabStoich-Assets"
	csp       = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
)

//go:embed dist/index.html dist/assets/* dist/fonts/* notices/*
var embedded embed.FS

type staticSite struct {
	files map[string][]byte
	stamp string
}

func loadSite() (*staticSite, error) {
	site := &staticSite{files: make(map[string][]byte)}
	digest := sha256.New()
	for _, dir := range []string{"dist", "notices"} {
		err := fs.WalkDir(embedded, dir, func(name string, info fs.DirEntry, err error) error {
			if err != nil || info.IsDir() {
				return err
			}
			data, err := embedded.ReadFile(name)
			if err != nil {
				return err
			}
			slug := "/" + strings.TrimPrefix(name, dir+"/")
			if dir == "notices" {
				slug = "/licenses" + slug
			} else {
				fmt.Fprintf(digest, "%s:%x\n", name, sha256.Sum256(data))
			}
			site.files[slug] = data
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	if site.files["/index.html"] == nil || site.files["/licenses/index.txt"] == nil {
		return nil, errors.New("缺少启动页或许可声明")
	}
	site.stamp = fmt.Sprintf("%x", digest.Sum(nil))
	return site, nil
}

func (site *staticSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	header := w.Header()
	header.Set("Content-Security-Policy", csp)
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("X-Frame-Options", "DENY")
	header.Set("Referrer-Policy", "no-referrer")
	header.Set("Cross-Origin-Resource-Policy", "same-origin")
	header.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	header.Set("Cache-Control", "no-cache")
	if r.Host != authority {
		http.Error(w, "请使用 "+origin, http.StatusBadRequest)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		header.Set("Allow", "GET, HEAD")
		http.Error(w, "仅支持读取", http.StatusMethodNotAllowed)
		return
	}
	target, _, _ := strings.Cut(r.RequestURI, "?")
	switch target {
	case "/":
		target = "/index.html"
	case "/licenses/":
		target = "/licenses/index.txt"
	}
	data, ok := site.files[target]
	if !ok {
		http.Error(w, "资源不存在", http.StatusNotFound)
		return
	}
	contentType := map[string]string{
		".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
		".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
		".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
	}[path.Ext(target)]
	if contentType == "" {
		http.Error(w, "资源不存在", http.StatusNotFound)
		return
	}
	header.Set("Content-Type", contentType)
	header.Set("Content-Length", strconv.Itoa(len(data)))
	if target == "/index.html" {
		header.Set(appHeader, site.stamp)
	}
	if r.Method == http.MethodGet {
		_, _ = w.Write(data)
	}
}

func serve(ctx context.Context, listener net.Listener, site *staticSite, openPage func(string)) error {
	server := &http.Server{Handler: site, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 15 * time.Second, IdleTimeout: 15 * time.Second, MaxHeaderBytes: 32 * 1024}
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	openPage(origin)
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		timeout, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		err := server.Shutdown(timeout)
		if err != nil {
			_ = server.Close()
		}
		<-done
		return err
	}
}

func siblingReady(ctx context.Context, stamp string) bool {
	transport := &http.Transport{DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 350 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	wait, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	ticker := time.NewTicker(75 * time.Millisecond)
	defer ticker.Stop()
	for {
		request, _ := http.NewRequestWithContext(wait, http.MethodHead, origin, nil)
		response, err := client.Do(request)
		if err == nil {
			_, _ = io.Copy(io.Discard, response.Body)
			_ = response.Body.Close()
			return response.StatusCode == http.StatusOK && response.Header.Get(appHeader) == stamp
		}
		select {
		case <-wait.Done():
			return false
		case <-ticker.C:
		}
	}
}
