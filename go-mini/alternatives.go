package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"unicode"
)

type AlternativeItem struct {
	Text string `json:"text"`
	Pos  string `json:"pos"`
	Hint string `json:"hint"`
}

type scoredAlt struct {
	text  string
	pos   string
	hint  string
	score int
}

var posLabelsZh = map[string]string{
	"noun":         "名词",
	"verb":         "动词",
	"adjective":    "形容词",
	"adverb":       "副词",
	"pronoun":      "代词",
	"preposition":  "介词",
	"conjunction":  "连词",
	"interjection": "感叹词",
	"abbreviation": "缩写",
	"phrase":       "短语",
}

func toGtxLang(code string) string {
	upper := strings.ToUpper(strings.TrimSpace(code))
	switch upper {
	case "", "AUTO":
		return "auto"
	case "ZH", "ZH-HANS", "ZH-CN":
		return "zh-CN"
	case "ZH-HANT", "ZH-TW":
		return "zh-TW"
	case "EN-US", "EN-GB", "EN":
		return "en"
	case "PT-BR", "PT-PT", "PT":
		return "pt"
	case "NB":
		return "no"
	default:
		return strings.ToLower(strings.Split(upper, "-")[0])
	}
}

func gtxQuery(sl, tl, text string, dts []string) []interface{} {
	q := strings.TrimSpace(text)
	if q == "" {
		return nil
	}
	v := url.Values{}
	v.Set("client", "gtx")
	v.Set("sl", sl)
	v.Set("tl", tl)
	v.Set("q", q)
	for _, dt := range dts {
		v.Add("dt", dt)
	}
	req, err := http.NewRequest(http.MethodGet, "https://translate.googleapis.com/translate_a/single?"+v.Encode(), nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", "DeedleLite/1.0.0")
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil
	}
	var out []interface{}
	if json.Unmarshal(raw, &out) != nil {
		return nil
	}
	return out
}

func extractGtxPrimary(data []interface{}) string {
	if len(data) == 0 {
		return ""
	}
	segs, ok := data[0].([]interface{})
	if !ok {
		return ""
	}
	var sb strings.Builder
	for _, s := range segs {
		arr, ok := s.([]interface{})
		if ok && len(arr) > 0 {
			if txt, ok := arr[0].(string); ok {
				sb.WriteString(txt)
			}
		}
	}
	return strings.TrimSpace(sb.String())
}

func extractGtxAt(data []interface{}) []string {
	var out []string
	if len(data) <= 5 {
		return out
	}
	segs, ok := data[5].([]interface{})
	if !ok {
		return out
	}
	for _, s := range segs {
		arr, ok := s.([]interface{})
		if !ok || len(arr) <= 2 {
			continue
		}
		cands, ok := arr[2].([]interface{})
		if !ok {
			continue
		}
		for _, c := range cands {
			ca, ok := c.([]interface{})
			if ok && len(ca) > 0 {
				if txt, ok := ca[0].(string); ok && strings.TrimSpace(txt) != "" {
					out = append(out, strings.TrimSpace(txt))
				}
			}
		}
	}
	return out
}

func extractGtxDict(data []interface{}, baseScore int) []scoredAlt {
	var out []scoredAlt
	if p := extractGtxPrimary(data); p != "" {
		out = append(out, scoredAlt{text: p, score: baseScore + 12})
	}
	for _, a := range extractGtxAt(data) {
		out = append(out, scoredAlt{text: a, score: baseScore + 8})
	}
	if len(data) > 1 {
		if groups, ok := data[1].([]interface{}); ok {
			for _, g := range groups {
				ga, ok := g.([]interface{})
				if !ok || len(ga) < 2 {
					continue
				}
				posRaw, _ := ga[0].(string)
				pos := posLabelsZh[strings.ToLower(posRaw)]
				if pos == "" {
					pos = posRaw
				}
				if len(ga) > 2 {
					if rich, ok := ga[2].([]interface{}); ok && len(rich) > 0 {
						for _, r := range rich {
							ra, ok := r.([]interface{})
							if !ok || len(ra) == 0 {
								continue
							}
							wt, _ := ra[0].(string)
							wt = strings.TrimSpace(wt)
							hint := ""
							if len(ra) > 1 {
								if backs, ok := ra[1].([]interface{}); ok {
									var parts []string
									for i, b := range backs {
										if i >= 3 {
											break
										}
										if bs, ok := b.(string); ok {
											parts = append(parts, bs)
										}
									}
									hint = strings.Join(parts, " / ")
								}
							}
							if wt != "" {
								out = append(out, scoredAlt{text: wt, pos: pos, hint: hint, score: baseScore + 5})
							}
						}
						continue
					}
				}
				if simple, ok := ga[1].([]interface{}); ok {
					for _, w := range simple {
						if wt, ok := w.(string); ok && strings.TrimSpace(wt) != "" {
							out = append(out, scoredAlt{text: strings.TrimSpace(wt), pos: pos, score: baseScore})
						}
					}
				}
			}
		}
	}
	return out
}

func lookupAlternatives(word, sourceText, targetSentence, sourceLang, targetLang string) map[string]interface{} {
	cleanWord := strings.TrimSpace(word)
	if cleanWord == "" {
		return map[string]interface{}{
			"word":                 "",
			"alignedSource":        "",
			"alternatives":         []AlternativeItem{},
			"sentenceAlternatives": []string{},
		}
	}

	sl := toGtxLang(sourceLang)
	tl := toGtxLang(targetLang)
	revTarget := sl
	if revTarget == "auto" {
		if strings.HasPrefix(tl, "en") {
			revTarget = "zh-CN"
		} else {
			revTarget = "en"
		}
	}

	revData := gtxQuery(tl, revTarget, cleanWord, []string{"t", "bd", "at"})
	primaryRev := extractGtxPrimary(revData)
	revCands := []string{}
	if primaryRev != "" {
		revCands = append(revCands, primaryRev)
	}
	revCands = append(revCands, extractGtxAt(revData)...)

	alignedSource := ""
	lowerSrc := strings.ToLower(sourceText)
	for _, c := range revCands {
		if c != "" && strings.Contains(lowerSrc, strings.ToLower(c)) {
			alignedSource = c
			break
		}
	}

	pivot := alignedSource
	if pivot == "" {
		pivot = primaryRev
	}

	var collected []scoredAlt
	if pivot != "" {
		effSl := sl
		if effSl == "auto" {
			effSl = revTarget
		}
		fwd := gtxQuery(effSl, tl, pivot, []string{"t", "bd", "at"})
		base := 72
		if alignedSource != "" {
			base = 90
		}
		collected = append(collected, extractGtxDict(fwd, base)...)
	}

	// Merge & deduplicate
	clickedLower := strings.ToLower(cleanWord)
	dedup := make(map[string]*scoredAlt)
	for i := range collected {
		it := collected[i]
		key := strings.ToLower(strings.TrimSpace(it.text))
		if key == "" || key == clickedLower {
			continue
		}
		if cur, ok := dedup[key]; ok {
			if it.score > cur.score {
				cur.score = it.score
			}
			if cur.pos == "" && it.pos != "" {
				cur.pos = it.pos
			}
			if cur.hint == "" && it.hint != "" {
				cur.hint = it.hint
			}
		} else {
			cp := it
			dedup[key] = &cp
		}
	}

	ranked := make([]*scoredAlt, 0, len(dedup))
	for _, v := range dedup {
		ranked = append(ranked, v)
	}
	sort.Slice(ranked, func(i, j int) bool {
		return ranked[i].score > ranked[j].score
	})

	alts := make([]AlternativeItem, 0, 12)
	for i, v := range ranked {
		if i >= 12 {
			break
		}
		alts = append(alts, AlternativeItem{Text: v.text, Pos: v.pos, Hint: v.hint})
	}

	sentAlts := []string{}
	trimmedSrc := strings.TrimSpace(sourceText)
	if trimmedSrc != "" && len([]rune(trimmedSrc)) <= 320 {
		sentData := gtxQuery(sl, tl, trimmedSrc, []string{"t", "at"})
		seen := map[string]bool{}
		cands := append([]string{extractGtxPrimary(sentData)}, extractGtxAt(sentData)...)
		for _, sc := range cands {
			sc = strings.TrimSpace(sc)
			if sc == "" || sc == strings.TrimSpace(targetSentence) {
				continue
			}
			lk := strings.ToLower(sc)
			if seen[lk] {
				continue
			}
			seen[lk] = true
			sentAlts = append(sentAlts, sc)
			if len(sentAlts) >= 4 {
				break
			}
		}
	}

	// Silence unused unicode import if not needed
	_ = unicode.IsLetter

	if alignedSource == "" {
		alignedSource = pivot
	}

	return map[string]interface{}{
		"word":                 cleanWord,
		"alignedSource":        alignedSource,
		"alternatives":         alts,
		"sentenceAlternatives": sentAlts,
	}
}

func lookupAlignedWord(word, sourceLang, targetLang string) map[string]interface{} {
	cleanWord := strings.TrimSpace(word)
	if cleanWord == "" {
		return map[string]interface{}{"word": "", "candidates": []string{}}
	}
	sl := toGtxLang(sourceLang)
	tl := toGtxLang(targetLang)
	data := gtxQuery(sl, tl, cleanWord, []string{"t", "bd", "at"})
	seen := map[string]bool{}
	candidates := []string{}
	push := func(val string) {
		c := strings.TrimSpace(val)
		if c == "" {
			return
		}
		lk := strings.ToLower(c)
		if seen[lk] {
			return
		}
		seen[lk] = true
		candidates = append(candidates, c)
	}
	if data != nil {
		push(extractGtxPrimary(data))
		for _, a := range extractGtxAt(data) {
			push(a)
		}
		if len(data) > 1 {
			if groups, ok := data[1].([]interface{}); ok {
				for _, g := range groups {
					ga, ok := g.([]interface{})
					if ok && len(ga) > 1 {
						if simple, ok := ga[1].([]interface{}); ok {
							for _, w := range simple {
								if ws, ok := w.(string); ok {
									push(ws)
								}
							}
						}
					}
				}
			}
		}
	}
	if len(candidates) > 24 {
		candidates = candidates[:24]
	}
	return map[string]interface{}{
		"word":       cleanWord,
		"candidates": candidates,
	}
}
