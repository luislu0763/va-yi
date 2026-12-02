package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

//go:embed web/* web/assets/*
var embeddedFiles embed.FS

const (
	defaultFreeHost = "https://api-free.deepl.com"
	defaultProHost  = "https://api.deepl.com"
)

type HistoryItem struct {
	ID                 string `json:"id"`
	SourceText         string `json:"sourceText"`
	TranslatedText     string `json:"translatedText"`
	SourceLang         string `json:"sourceLang"`
	DetectedSourceLang string `json:"detectedSourceLang"`
	TargetLang         string `json:"targetLang"`
	Starred            bool   `json:"starred"`
	Timestamp          int64  `json:"timestamp"`
}

type AppConfig struct {
	ApiKey                     string        `json:"apiKey"`
	CustomEndpoint             string        `json:"customEndpoint"`
	SourceLang                 string        `json:"sourceLang"`
	TargetLang                 string        `json:"targetLang"`
	SecondaryTargetLang        string        `json:"secondaryTargetLang"`
	SmartAutoFlip              bool          `json:"smartAutoFlip"`
	AutoTranslate              bool          `json:"autoTranslate"`
	DebounceMs                 int           `json:"debounceMs"`
	AutoCopyResult             bool          `json:"autoCopyResult"`
	CleanPdfNewlinesOnPaste    bool          `json:"cleanPdfNewlinesOnPaste"`
	PreserveFormatting         bool          `json:"preserveFormatting"`
	Formality                  string        `json:"formality"`
	Theme                      string        `json:"theme"`
	LayoutMode                 string        `json:"layoutMode"`
	AlwaysOnTop                bool          `json:"alwaysOnTop"`
	CloseToTray                bool          `json:"closeToTray"`
	EnableCtrlCC               bool          `json:"enableCtrlCC"`
	CtrlCCIntervalMs           int           `json:"ctrlCCIntervalMs"`
	ShortcutTranslateClipboard string        `json:"shortcutTranslateClipboard"`
	ShortcutToggleWindow       string        `json:"shortcutToggleWindow"`
	History                    []HistoryItem `json:"history"`
}

func defaultConfig() AppConfig {
	return AppConfig{
		SourceLang:                 "AUTO",
		TargetLang:                 "ZH-HANS",
		SecondaryTargetLang:        "EN-US",
		SmartAutoFlip:              true,
		AutoTranslate:              true,
		DebounceMs:                 550,
		PreserveFormatting:         true,
		Formality:                  "default",
		Theme:                      "light",
		LayoutMode:                 "horizontal",
		CloseToTray:                true,
		EnableCtrlCC:               true,
		CtrlCCIntervalMs:           450,
		ShortcutTranslateClipboard: "Alt+D",
		ShortcutToggleWindow:       "Alt+Shift+D",
		History:                    []HistoryItem{},
	}
}

type ConfigStore struct {
	mu       sync.Mutex
	filePath string
	data     AppConfig
}

func newConfigStore() *ConfigStore {
	baseDir, err := os.UserConfigDir()
	if err != nil || baseDir == "" {
		home, _ := os.UserHomeDir()
		baseDir = filepath.Join(home, ".deedle-lite")
	} else {
		baseDir = filepath.Join(baseDir, "deedle-lite")
	}
	cs := &ConfigStore{
		filePath: filepath.Join(baseDir, "config.json"),
		data:     defaultConfig(),
	}
	cs.load()
	return cs
}

func (cs *ConfigStore) load() {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	raw, err := os.ReadFile(cs.filePath)
	if err != nil {
		return
	}
	cfg := defaultConfig()
	if err := json.Unmarshal(raw, &cfg); err == nil {
		if cfg.History == nil {
			cfg.History = []HistoryItem{}
		}
		cs.data = cfg
	}
}

func (cs *ConfigStore) saveLocked() {
	_ = os.MkdirAll(filepath.Dir(cs.filePath), 0755)
	raw, err := json.MarshalIndent(cs.data, "", "  ")
	if err == nil {
		_ = os.WriteFile(cs.filePath, raw, 0600)
	}
}

func (cs *ConfigStore) get() AppConfig {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.data
}

func (cs *ConfigStore) updateFromPatch(patch map[string]interface{}) AppConfig {
	cs.mu.Lock()
	defer cs.mu.Unlock()

	curBytes, _ := json.Marshal(cs.data)
	var merged map[string]interface{}
	_ = json.Unmarshal(curBytes, &merged)
	for k, v := range patch {
		merged[k] = v
	}
	nextBytes, _ := json.Marshal(merged)
	nextCfg := defaultConfig()
	if err := json.Unmarshal(nextBytes, &nextCfg); err == nil {
		nextCfg.ApiKey = strings.TrimSpace(nextCfg.ApiKey)
		nextCfg.CustomEndpoint = strings.TrimSpace(nextCfg.CustomEndpoint)
		if nextCfg.History == nil {
			nextCfg.History = []HistoryItem{}
		}
		cs.data = nextCfg
		cs.saveLocked()
	}
	return cs.data
}

func (cs *ConfigStore) addHistory(srcText, tgtText, srcLang, detectedLang, tgtLang string) []HistoryItem {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	srcText = strings.TrimSpace(srcText)
	tgtText = strings.TrimSpace(tgtText)
	if srcText == "" || tgtText == "" {
		return cs.data.History
	}

	starred := false
	filtered := make([]HistoryItem, 0, len(cs.data.History)+1)
	for _, h := range cs.data.History {
		if h.SourceText == srcText && h.TargetLang == tgtLang {
			starred = h.Starred
			continue
		}
		filtered = append(filtered, h)
	}

	if len([]rune(srcText)) > 2000 {
		srcText = string([]rune(srcText)[:2000])
	}
	if len([]rune(tgtText)) > 2000 {
		tgtText = string([]rune(tgtText)[:2000])
	}

	item := HistoryItem{
		ID:                 fmt.Sprintf("%d", time.Now().UnixNano()),
		SourceText:         srcText,
		TranslatedText:     tgtText,
		SourceLang:         srcLang,
		DetectedSourceLang: detectedLang,
		TargetLang:         tgtLang,
		Starred:            starred,
		Timestamp:          time.Now().UnixMilli(),
	}

	next := append([]HistoryItem{item}, filtered...)
	if len(next) > 60 {
		kept := make([]HistoryItem, 0, 60)
		for i, h := range next {
			if h.Starred || i < 60 {
				kept = append(kept, h)
			}
		}
		next = kept
	}
	cs.data.History = next
	cs.saveLocked()
	return cs.data.History
}

func (cs *ConfigStore) toggleStar(id string) []HistoryItem {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	for i := range cs.data.History {
		if cs.data.History[i].ID == id {
			cs.data.History[i].Starred = !cs.data.History[i].Starred
			break
		}
	}
	cs.saveLocked()
	return cs.data.History
}

func (cs *ConfigStore) deleteItem(id string) []HistoryItem {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	out := make([]HistoryItem, 0, len(cs.data.History))
	for _, h := range cs.data.History {
		if h.ID != id {
			out = append(out, h)
		}
	}
	cs.data.History = out
	cs.saveLocked()
	return cs.data.History
}

func (cs *ConfigStore) clearHistory(keepStarred bool) []HistoryItem {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if !keepStarred {
		cs.data.History = []HistoryItem{}
	} else {
		out := make([]HistoryItem, 0)
		for _, h := range cs.data.History {
			if h.Starred {
				out = append(out, h)
			}
		}
		cs.data.History = out
	}
	cs.saveLocked()
	return cs.data.History
}

func resolveBaseURL(apiKey, customEndpoint string) (string, string) {
	ep := strings.TrimRight(strings.TrimSpace(customEndpoint), "/")
	if ep != "" {
		ep = strings.TrimSuffix(ep, "/v2")
		return ep, "CUSTOM"
	}
	if strings.HasSuffix(strings.TrimSpace(apiKey), ":fx") {
		return defaultFreeHost, "FREE"
	}
	return defaultProHost, "PRO"
}

func mapDeepLError(status int, rawBody []byte, apiKey string) (string, string) {
	detail := ""
	var parsed map[string]interface{}
	if json.Unmarshal(rawBody, &parsed) == nil {
		if m, ok := parsed["message"].(string); ok {
			detail = m
		}
	}
	switch status {
	case 400:
		if detail != "" {
			return fmt.Sprintf("请求参数有误（400）：%s", detail), "BAD_REQUEST"
		}
		return "请求参数有误（400）", "BAD_REQUEST"
	case 401, 403:
		if strings.HasSuffix(strings.TrimSpace(apiKey), ":fx") {
			return fmt.Sprintf("API 密钥验证失败（%d），请检查免费版密钥是否有效。", status), "AUTH_FAILED"
		}
		return fmt.Sprintf("API 密钥验证失败（%d），若为免费版密钥请确认包含末尾的 :fx。", status), "AUTH_FAILED"
	case 413:
		return "单次翻译文本过长（413），请分段翻译。", "PAYLOAD_TOO_LARGE"
	case 429:
		return "请求过于频繁（429），请稍后再试。", "RATE_LIMITED"
	case 456:
		return "本月 DeepL API 字符额度已用尽（456）。", "QUOTA_EXCEEDED"
	default:
		if detail != "" {
			return fmt.Sprintf("DeepL 请求失败（HTTP %d）：%s", status, detail), "HTTP_ERROR"
		}
		return fmt.Sprintf("DeepL 请求失败（HTTP %d）", status), "HTTP_ERROR"
	}
}

var httpClient = &http.Client{Timeout: 15 * time.Second}

func writeJSON(w http.ResponseWriter, obj interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(obj)
}

func openAppWindow(url string) {
	if runtime.GOOS != "windows" {
		return
	}
	// Prefer Microsoft Edge (preinstalled on Windows 10/11) in chromeless --app window mode
	edgePaths := []string{
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("LocalAppData"), "Microsoft", "Edge", "Application", "msedge.exe"),
	}
	for _, p := range edgePaths {
		if p != "" {
			if _, err := os.Stat(p); err == nil {
				cmd := exec.Command(p, "--app="+url, "--window-size=980,640")
				_ = cmd.Start()
				return
			}
		}
	}
	// Fallback to Chrome --app or default browser
	chromePaths := []string{
		filepath.Join(os.Getenv("ProgramFiles"), "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(os.Getenv("LocalAppData"), "Google", "Chrome", "Application", "chrome.exe"),
	}
	for _, p := range chromePaths {
		if p != "" {
			if _, err := os.Stat(p); err == nil {
				cmd := exec.Command(p, "--app="+url, "--window-size=980,640")
				_ = cmd.Start()
				return
			}
		}
	}
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

func main() {
	// If an instance is already running on 127.0.0.1:13456, just open a new app window to it!
	const fixedAddr = "127.0.0.1:13456"
	ln, err := net.Listen("tcp", fixedAddr)
	if err != nil {
		openAppWindow("http://" + fixedAddr)
		return
	}

	store := newConfigStore()
	webRoot, _ := fs.Sub(embeddedFiles, "web")
	fileServer := http.FileServer(http.FS(webRoot))

	mux := http.NewServeMux()

	mux.HandleFunc("/api/config", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			writeJSON(w, map[string]interface{}{"ok": true, "data": store.get()})
			return
		}
		if r.Method == http.MethodPost {
			var patch map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&patch)
			updated := store.updateFromPatch(patch)
			setCtrlCCConfig(updated.EnableCtrlCC, updated.CtrlCCIntervalMs)
			writeJSON(w, map[string]interface{}{"ok": true, "data": updated})
			return
		}
	})

	mux.HandleFunc("/api/capabilities", func(w http.ResponseWriter, r *http.Request) {
		isWin := runtime.GOOS == "windows"
		writeJSON(w, map[string]interface{}{
			"ok": true,
			"data": map[string]interface{}{
				"isElectron":    false,
				"isWindows":     isWin,
				"globalHotkeys": isWin,
				"ctrlCC":        isWin,
			},
		})
	})

	mux.HandleFunc("/api/alternatives", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Word           string `json:"word"`
			SourceText     string `json:"sourceText"`
			TargetSentence string `json:"targetSentence"`
			SourceLang     string `json:"sourceLang"`
			TargetLang     string `json:"targetLang"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		data := lookupAlternatives(payload.Word, payload.SourceText, payload.TargetSentence, payload.SourceLang, payload.TargetLang)
		writeJSON(w, map[string]interface{}{"ok": true, "data": data})
	})

	mux.HandleFunc("/api/align-word", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Word       string `json:"word"`
			SourceLang string `json:"sourceLang"`
			TargetLang string `json:"targetLang"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		data := lookupAlignedWord(payload.Word, payload.SourceLang, payload.TargetLang)
		writeJSON(w, map[string]interface{}{"ok": true, "data": data})
	})

	mux.HandleFunc("/api/translate", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			ApiKey             *string `json:"apiKey"`
			CustomEndpoint     *string `json:"customEndpoint"`
			Text               string  `json:"text"`
			SourceLang         string  `json:"sourceLang"`
			TargetLang         string  `json:"targetLang"`
			Formality          string  `json:"formality"`
			PreserveFormatting *bool   `json:"preserveFormatting"`
			Context            string  `json:"context"`
			RecordHistory      *bool   `json:"recordHistory"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		cfg := store.get()

		apiKey := cfg.ApiKey
		if payload.ApiKey != nil {
			apiKey = strings.TrimSpace(*payload.ApiKey)
		}
		customEp := cfg.CustomEndpoint
		if payload.CustomEndpoint != nil {
			customEp = strings.TrimSpace(*payload.CustomEndpoint)
		}

		if apiKey == "" {
			writeJSON(w, map[string]interface{}{
				"ok":         false,
				"error":      "尚未填写 DeepL API 密钥，请点击顶部状态栏进行配置。",
				"code":       "MISSING_KEY",
				"statusCode": 401,
			})
			return
		}

		if strings.TrimSpace(payload.Text) == "" {
			writeJSON(w, map[string]interface{}{
				"ok": true,
				"data": map[string]interface{}{
					"text":               "",
					"detectedSourceLang": "",
					"elapsedMs":          0,
					"history":            cfg.History,
				},
			})
			return
		}

		baseURL, planType := resolveBaseURL(apiKey, customEp)
		targetLang := strings.ToUpper(payload.TargetLang)
		if targetLang == "" {
			targetLang = "ZH-HANS"
		}
		preserve := cfg.PreserveFormatting
		if payload.PreserveFormatting != nil {
			preserve = *payload.PreserveFormatting
		}

		reqBody := map[string]interface{}{
			"text":                []string{payload.Text},
			"target_lang":         targetLang,
			"preserve_formatting": preserve,
		}
		srcLang := strings.ToUpper(strings.TrimSpace(payload.SourceLang))
		if srcLang != "" && srcLang != "AUTO" {
			reqBody["source_lang"] = strings.Split(srcLang, "-")[0]
		}
		if payload.Formality != "" && payload.Formality != "default" {
			reqBody["formality"] = payload.Formality
		}
		if strings.TrimSpace(payload.Context) != "" {
			reqBody["context"] = strings.TrimSpace(payload.Context)
		}

		rawReq, _ := json.Marshal(reqBody)
		httpReq, _ := http.NewRequest(http.MethodPost, baseURL+"/v2/translate", bytes.NewReader(rawReq))
		httpReq.Header.Set("Authorization", "DeepL-Auth-Key "+apiKey)
		httpReq.Header.Set("Content-Type", "application/json")
		httpReq.Header.Set("User-Agent", "DeedleLite/1.0.0")

		started := time.Now()
		resp, err := httpClient.Do(httpReq)
		elapsed := time.Since(started).Milliseconds()
		if err != nil {
			writeJSON(w, map[string]interface{}{
				"ok":    false,
				"error": "网络请求失败：" + err.Error(),
				"code":  "NETWORK_ERROR",
			})
			return
		}
		defer resp.Body.Close()
		rawResp, _ := io.ReadAll(resp.Body)

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			msg, code := mapDeepLError(resp.StatusCode, rawResp, apiKey)
			writeJSON(w, map[string]interface{}{
				"ok":         false,
				"error":      msg,
				"code":       code,
				"statusCode": resp.StatusCode,
			})
			return
		}

		var dlResp struct {
			Translations []struct {
				Text                   string `json:"text"`
				DetectedSourceLanguage string `json:"detected_source_language"`
			} `json:"translations"`
		}
		if err := json.Unmarshal(rawResp, &dlResp); err != nil || len(dlResp.Translations) == 0 {
			writeJSON(w, map[string]interface{}{
				"ok":    false,
				"error": "解析 DeepL 返回结果失败。",
				"code":  "PARSE_ERROR",
			})
			return
		}

		first := dlResp.Translations[0]
		hist := cfg.History
		if payload.RecordHistory == nil || *payload.RecordHistory {
			hist = store.addHistory(payload.Text, first.Text, srcLang, first.DetectedSourceLanguage, targetLang)
		}

		writeJSON(w, map[string]interface{}{
			"ok": true,
			"data": map[string]interface{}{
				"text":               first.Text,
				"detectedSourceLang": first.DetectedSourceLanguage,
				"elapsedMs":          elapsed,
				"planType":           planType,
				"endpointHost":       baseURL,
				"history":            hist,
			},
		})
	})

	mux.HandleFunc("/api/usage", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			ApiKey         *string `json:"apiKey"`
			CustomEndpoint *string `json:"customEndpoint"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		cfg := store.get()
		apiKey := cfg.ApiKey
		if payload.ApiKey != nil {
			apiKey = strings.TrimSpace(*payload.ApiKey)
		}
		customEp := cfg.CustomEndpoint
		if payload.CustomEndpoint != nil {
			customEp = strings.TrimSpace(*payload.CustomEndpoint)
		}
		if apiKey == "" {
			writeJSON(w, map[string]interface{}{"ok": false, "error": "请先填写 API 密钥", "code": "MISSING_KEY"})
			return
		}

		baseURL, planType := resolveBaseURL(apiKey, customEp)
		httpReq, _ := http.NewRequest(http.MethodGet, baseURL+"/v2/usage", nil)
		httpReq.Header.Set("Authorization", "DeepL-Auth-Key "+apiKey)
		httpReq.Header.Set("User-Agent", "DeedleLite/1.0.0")

		resp, err := httpClient.Do(httpReq)
		if err != nil {
			writeJSON(w, map[string]interface{}{"ok": false, "error": "网络连接失败：" + err.Error()})
			return
		}
		defer resp.Body.Close()
		rawResp, _ := io.ReadAll(resp.Body)
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			msg, code := mapDeepLError(resp.StatusCode, rawResp, apiKey)
			writeJSON(w, map[string]interface{}{"ok": false, "error": msg, "code": code, "statusCode": resp.StatusCode})
			return
		}
		var usage struct {
			CharacterCount int64 `json:"character_count"`
			CharacterLimit int64 `json:"character_limit"`
		}
		_ = json.Unmarshal(rawResp, &usage)
		writeJSON(w, map[string]interface{}{
			"ok": true,
			"data": map[string]interface{}{
				"characterCount": usage.CharacterCount,
				"characterLimit": usage.CharacterLimit,
				"planType":       planType,
				"endpointHost":   baseURL,
			},
		})
	})

	mux.HandleFunc("/api/languages", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			ApiKey         *string `json:"apiKey"`
			CustomEndpoint *string `json:"customEndpoint"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		cfg := store.get()
		apiKey := cfg.ApiKey
		if payload.ApiKey != nil {
			apiKey = strings.TrimSpace(*payload.ApiKey)
		}
		customEp := cfg.CustomEndpoint
		if payload.CustomEndpoint != nil {
			customEp = strings.TrimSpace(*payload.CustomEndpoint)
		}
		if apiKey == "" {
			writeJSON(w, map[string]interface{}{"ok": false, "error": "请先填写 API 密钥"})
			return
		}
		baseURL, _ := resolveBaseURL(apiKey, customEp)

		fetchLangs := func(kind string) []interface{} {
			req, _ := http.NewRequest(http.MethodGet, baseURL+"/v2/languages?type="+kind, nil)
			req.Header.Set("Authorization", "DeepL-Auth-Key "+apiKey)
			resp, err := httpClient.Do(req)
			if err != nil {
				return []interface{}{}
			}
			defer resp.Body.Close()
			if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				return []interface{}{}
			}
			var arr []interface{}
			_ = json.NewDecoder(resp.Body).Decode(&arr)
			return arr
		}

		src := fetchLangs("source")
		tgt := fetchLangs("target")
		writeJSON(w, map[string]interface{}{
			"ok":   true,
			"data": map[string]interface{}{"source": src, "target": tgt},
		})
	})

	mux.HandleFunc("/api/history/star", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ID string `json:"id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		writeJSON(w, map[string]interface{}{"ok": true, "data": store.toggleStar(body.ID)})
	})

	mux.HandleFunc("/api/history/delete", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ID string `json:"id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		writeJSON(w, map[string]interface{}{"ok": true, "data": store.deleteItem(body.ID)})
	})

	mux.HandleFunc("/api/history/clear", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			KeepStarred *bool `json:"keepStarred"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		keep := true
		if body.KeepStarred != nil {
			keep = *body.KeepStarred
		}
		writeJSON(w, map[string]interface{}{"ok": true, "data": store.clearHistory(keep)})
	})

	var (
		sseMu       sync.Mutex
		sseClients  = make(map[chan string]struct{})
		pendingClip string
	)

	broadcastClipboard := func(clipText string) {
		sseMu.Lock()
		if len(sseClients) == 0 {
			pendingClip = clipText
			sseMu.Unlock()
			openAppWindow("http://" + fixedAddr)
			return
		}
		for ch := range sseClients {
			select {
			case ch <- clipText:
			default:
			}
		}
		sseMu.Unlock()
		if !focusExistingDeedleWindow() {
			openAppWindow("http://" + fixedAddr)
		}
	}

	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "SSE unsupported", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")

		ch := make(chan string, 4)
		sseMu.Lock()
		sseClients[ch] = struct{}{}
		queued := pendingClip
		pendingClip = ""
		sseMu.Unlock()

		defer func() {
			sseMu.Lock()
			delete(sseClients, ch)
			sseMu.Unlock()
		}()

		fmt.Fprintf(w, ": connected\n\n")
		flusher.Flush()

		if strings.TrimSpace(queued) != "" {
			raw, _ := json.Marshal(map[string]string{"text": queued})
			fmt.Fprintf(w, "event: translate\ndata: %s\n\n", string(raw))
			flusher.Flush()
		}

		for {
			select {
			case <-r.Context().Done():
				return
			case txt := <-ch:
				raw, _ := json.Marshal(map[string]string{"text": txt})
				fmt.Fprintf(w, "event: translate\ndata: %s\n\n", string(raw))
				flusher.Flush()
			}
		}
	})

	mux.Handle("/", fileServer)

	initCfg := store.get()
	startPlatformHotkeys(
		initCfg.ShortcutTranslateClipboard,
		initCfg.ShortcutToggleWindow,
		initCfg.EnableCtrlCC,
		initCfg.CtrlCCIntervalMs,
		broadcastClipboard,
		func() {
			if !focusExistingDeedleWindow() {
				openAppWindow("http://" + fixedAddr)
			}
		},
	)

	go func() {
		time.Sleep(180 * time.Millisecond)
		openAppWindow("http://" + fixedAddr)
	}()

	_ = http.Serve(ln, mux)
}
