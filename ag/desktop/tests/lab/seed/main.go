// Disposable loopback-only test data. No console access or consent.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/Wei-Shaw/sub2api/ent"
	_ "github.com/Wei-Shaw/sub2api/ent/runtime"
	_ "github.com/lib/pq"
	"golang.org/x/crypto/bcrypt"
	"os"
	"regexp"
	"strconv"
	"strings"
)

func require[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}
func main() {
	port := require(strconv.Atoi(os.Getenv("LAB_PORT")))
	modelPort := require(strconv.Atoi(os.Getenv("LAB_MODEL")))
	if len(os.Getenv("LAB_PG")) != 64 || len(os.Getenv("LAB_LOGIN")) != 64 || len(os.Getenv("LAB_UPSTREAM")) != 64 || port < 1024 || modelPort < 1024 {
		panic("bad port")
	}
	ctx := context.Background()
	conn := require(ent.Open("postgres", fmt.Sprintf("host=127.0.0.1 port=%d user=postgres dbname=review password=%s sslmode=disable", port, os.Getenv("LAB_PG"))))
	defer conn.Close()
	if require(conn.User.Query().Count(ctx)) != 1 || require(conn.Account.Query().Count(ctx)) != 0 {
		panic("not a new fixture")
	}
	name := "Qwen3-1.7B"
	wired := os.Getenv("LAB_SCRIPTED") == "1"
	if wired {
		if os.Getenv("LAB_SECOND_MODEL") == "" || os.Getenv("LAB_NATIVE_CATALOG") != "" {
			panic("scripted adapters require an isolated pair")
		}
		name = "gpt-ag-fixture"
	}
	// Only the effort test uses concrete identifiers. Every physical account
	// still points to a disposable loopback peer, including Composite routes.
	effortCase := os.Getenv("LAB_EFFORT_CASE")
	if effortCase != "" {
		if !wired || (effortCase != "normal" && effortCase != "policy") {
			panic("unexpected effort case")
		}
		name = "gpt-6.3-astra"
	}
	pictures := wired && os.Getenv("LAB_IMAGES") == "1"
	chatModels := []string{name}
	if pictures {
		chatModels = append(chatModels, "gpt-image-2")
	}
	var messageModels []string
	if effortCase == "normal" {
		chatModels = nil
		var requested []string
		if json.Unmarshal([]byte(os.Getenv("LAB_EFFORT_MODELS")), &requested) != nil || len(requested) < 2 || len(requested) > 128 {
			panic("unexpected effort matrix")
		}
		key := regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$")
		seen := make(map[string]bool)
		for _, model := range requested {
			if !key.MatchString(model) || seen[model] {
				panic("invalid test route")
			}
			seen[model] = true
			if strings.HasPrefix(model, "claude-") {
				messageModels = append(messageModels, model)
			} else {
				chatModels = append(chatModels, model)
			}
		}
		if !seen[name] || !seen["claude-haiku-5-5"] {
			panic("missing probe route")
		}
	}
	modelMap := make(map[string]string, len(chatModels))
	for _, model := range chatModels {
		modelMap[model] = model
	}
	prices := require(json.Marshal([]map[string]any{{"platform": "openai", "models": []string{name}, "billing_mode": "token", "input_price": 0.000001, "output_price": 0.000002}}))
	group := require(conn.Group.Create().SetName("桌面验收").SetPlatform("openai").SetSubscriptionType("standard").SetRateMultiplier(1).SetIsExclusive(true).SetStatus("active").SetModelPricing(prices).Save(ctx))
	hash := require(bcrypt.GenerateFromPassword([]byte(os.Getenv("LAB_LOGIN")), bcrypt.DefaultCost))
	user := require(conn.User.Create().SetUsername("AG Reviewer").SetEmail("reviewer@example.test").SetPasswordHash(string(hash)).SetRole("user").SetStatus("active").SetRestrictPublicGroups(true).SetBalance(10).SetConcurrency(2).Save(ctx))
	require(conn.UserAllowedGroup.Create().SetUserID(user.ID).SetGroupID(group.ID).Save(ctx))
	// Secondary accounts exist only in this disposable database.
	for _, item := range []struct {
		name    string
		balance float64
		allowed bool
	}{
		{"no-access", 10, false}, {"zero", 0, true}, {"other", 10, true}, {"empty", 10, true}, {"choice", 10, true},
	} {
		secondary := require(conn.User.Create().SetUsername(item.name).SetEmail(item.name + "@example.test").SetPasswordHash(string(hash)).SetRole("user").SetStatus("active").SetRestrictPublicGroups(true).SetBalance(item.balance).SetConcurrency(1).Save(ctx))
		if item.allowed {
			gid := group.ID
			if item.name == "empty" || item.name == "choice" {
				empty := require(conn.Group.Create().SetName("No accounts " + item.name).SetSortOrder(-1).SetPlatform("openai").SetSubscriptionType("standard").SetIsExclusive(true).SetStatus("active").Save(ctx))
				gid = empty.ID
				if item.name == "choice" {
					require(conn.UserAllowedGroup.Create().SetUserID(secondary.ID).SetGroupID(group.ID).Save(ctx))
				}
			}
			require(conn.UserAllowedGroup.Create().SetUserID(secondary.ID).SetGroupID(gid).Save(ctx))
		}
	}
	up := require(conn.Account.Create().SetName("Local only · " + name).SetStatus("active").SetPlatform("openai").SetType("apikey").SetCredentials(map[string]any{"api_key": os.Getenv("LAB_UPSTREAM"), "base_url": fmt.Sprintf("http://127.0.0.1:%d", modelPort), "model_mapping": modelMap}).SetExtra(map[string]any{"openai_responses_supported": false}).SetSchedulable(true).SetConcurrency(2).SetPriority(1).Save(ctx))
	require(conn.AccountGroup.Create().SetGroupID(group.ID).SetAccountID(up.ID).SetPriority(1).Save(ctx))
	// Catalog-only reproduction of native subscriptions without model_mapping.
	// No upstream token, endpoint, model server or production user is present.
	if os.Getenv("LAB_NATIVE_CATALOG") == "1" {
		if os.Getenv("LAB_SECOND_MODEL") != "" {
			panic("unexpected inference fixture")
		}
		tester := require(conn.User.Create().SetUsername("Catalog review").SetEmail("catalog@example.test").
			SetPasswordHash(string(hash)).SetRole("user").SetStatus("active").SetRestrictPublicGroups(true).
			SetBalance(10).SetConcurrency(1).Save(ctx))
		mixed := require(conn.Group.Create().SetName("Native · Composite").SetPlatform("composite").
			SetSubscriptionType("standard").SetIsExclusive(true).SetStatus("active").Save(ctx))
		require(conn.UserAllowedGroup.Create().SetUserID(tester.ID).SetGroupID(mixed.ID).Save(ctx))
		for _, platform := range []string{"anthropic", "openai"} {
			single := require(conn.Group.Create().SetName("Native · " + platform).SetPlatform(platform).
				SetSubscriptionType("standard").SetIsExclusive(true).SetStatus("active").Save(ctx))
			require(conn.UserAllowedGroup.Create().SetUserID(tester.ID).SetGroupID(single.ID).Save(ctx))
			provider := require(conn.Account.Create().SetName("Catalog only · " + platform).SetStatus("active").
				SetPlatform(platform).SetType("oauth").SetCredentials(map[string]any{}).
				SetSchedulable(true).SetConcurrency(1).SetPriority(1).Save(ctx))
			for _, target := range []int64{single.ID, mixed.ID} {
				require(conn.AccountGroup.Create().SetGroupID(target).SetAccountID(provider.ID).SetPriority(1).Save(ctx))
			}
		}
	}
	// Optional two-model review. Each protocol has its own loopback server,
	// model weights and group. No provider key, real account or paid upstream.
	if other := os.Getenv("LAB_SECOND_MODEL"); other != "" {
		secondPort := require(strconv.Atoi(other))
		if secondPort < 1024 || secondPort > 65535 || secondPort == modelPort {
			panic("invalid secondary port")
		}
		small := "Qwen3-0.6B"
		if wired {
			small = "claude-ag-fixture"
		}
		if effortCase != "" {
			small = "claude-haiku-5-5"
		}
		if len(messageModels) == 0 {
			messageModels = []string{small}
		}
		messageMap := make(map[string]string, len(messageModels))
		for _, model := range messageModels {
			messageMap[model] = model
		}
		peer := require(conn.Account.Create().SetName("Messages · " + small).SetStatus("active").SetPlatform("anthropic").SetType("apikey").SetCredentials(map[string]any{
			"api_key": os.Getenv("LAB_UPSTREAM"), "base_url": fmt.Sprintf("http://127.0.0.1:%d", secondPort), "model_mapping": messageMap,
		}).SetSchedulable(true).SetConcurrency(1).SetPriority(1).Save(ctx))
		reviewer := require(conn.User.Create().SetUsername("AG Workflow Review").SetEmail("workflow@example.test").SetPasswordHash(string(hash)).SetRole("user").SetStatus("active").SetRestrictPublicGroups(true).SetBalance(10).SetConcurrency(2).Save(ctx))
		type route struct {
			platform, model string
			id              int64
		}
		var providers []route
		for _, model := range messageModels {
			providers = append(providers, route{"anthropic", model, peer.ID})
		}
		for _, model := range chatModels {
			providers = append(providers, route{"openai", model, up.ID})
		}
		for index, spec := range []struct{ platform, name string }{
			{"composite", "Composite · 双模型协作"}, {"anthropic", "Anthropic · 专属组"}, {"openai", "OpenAI · 专属组"},
		} {
			var rates []map[string]any
			for _, p := range providers {
				if spec.platform == "composite" || spec.platform == p.platform {
					rates = append(rates, map[string]any{"platform": p.platform, "models": []string{p.model}, "billing_mode": "token", "input_price": 0.000001, "output_price": 0.000002})
				}
			}
			create := conn.Group.Create().SetName(spec.name).SetSortOrder(-30 + index).SetPlatform(spec.platform).SetSubscriptionType("standard").SetRateMultiplier(1).SetIsExclusive(true).SetStatus("active").SetModelPricing(require(json.Marshal(rates)))
			if pictures && spec.platform != "anthropic" {
				create.SetAllowImageGeneration(true)
			}
			if effortCase == "policy" {
				action := "downgrade"
				if spec.platform == "composite" {
					action = "deny"
				}
				create.SetMaxReasoningEffort("medium").SetMaxReasoningEffortOverLimit(action)
			}
			target := require(create.Save(ctx))
			joined := make(map[int64]bool)
			require(conn.UserAllowedGroup.Create().SetUserID(reviewer.ID).SetGroupID(target.ID).Save(ctx))
			for _, p := range providers {
				if spec.platform != "composite" && spec.platform != p.platform {
					continue
				}
				if !joined[p.id] {
					require(conn.AccountGroup.Create().SetGroupID(target.ID).SetAccountID(p.id).SetPriority(1).Save(ctx))
					joined[p.id] = true
				}
				if spec.platform == "composite" {
					endpoint := "chat_completions"
					if pictures && p.model == "gpt-image-2" {
						endpoint = "images"
					}
					require(conn.CompositeModelRoute.Create().SetGroupID(target.ID).SetPublicModel(p.model).SetUpstreamModel(p.model).
						SetMatchType("exact").SetTargetPlatform(p.platform).SetEndpoint(endpoint).SetEnabled(true).Save(ctx))
				}
			}
		}
	}
	fmt.Printf("%d %d %d", user.ID, group.ID, up.ID)
}
