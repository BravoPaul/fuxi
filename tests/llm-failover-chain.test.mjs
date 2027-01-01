import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { VERTICAL_CONFIG } from '../verticals/skincare-image-text/config.mjs';
import { loadSharedProfiles } from '../src/bridges/load-shared-profiles.mjs';
import { loadBloggerMemories } from '../src/engine/blogger-memory.mjs';
import { convertLegacyV2BriefToV3 } from '../src/lib/brief-accessors.mjs';
import {
  resolveLlmApiConfig,
  resolveFallbackLlmApiChain,
  resolveFallbackLlmApiConfig,
  synthesizeWithLlm,
} from '../src/synthesis/llm-synthesizer.mjs';

const FUXI_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function sanitizeLegacy20261227MockBriefs(briefs) {
  return (briefs || []).map((raw) => {
    const b = JSON.parse(JSON.stringify(raw));
    if (b.topic_id === 'FX-20261227-B05-02' && b.product_and_ammo?.primary_sku?.sku_id === 'clarins_double_serum') {
      b.product_and_ammo.primary_sku = {
        sku_id: 'proya_source_power',
        name: '珀莱雅 源力修护精华 2.0',
        brand: '珀莱雅',
        category: '面部精华',
        price_tier: '中端150-400',
      };
      b.product_and_ammo.secondary_skus = [];
      b.topic_and_hook.search_core_query = '珀莱雅源力精华脂皮';
      b.topic_and_hook.title_directions = [
        '脂皮慎入修护精华！珀莱雅源力实测避雷',
        '珀莱雅源力2.0也会泛红？脂皮人群自查',
        '脂皮维稳精华怎么选？源力2.0真实反馈',
      ];
      b.topic_and_hook.ctr_hook.core_hook = '脂皮用源力2.0会泛红？';
      b.topic_and_hook.ctr_hook.sub_hook = '脂皮维稳避雷与实测反馈拆解';
      b.topic_and_hook.ctr_hook.must_show_entities = ['珀莱雅源力修护精华2.0'];
      b.topic_and_hook.core_angle = '野生追爆辟谣｜修护精华脂皮能闭眼冲？拆解珀莱雅源力2.0泛红避雷真相';
      b.topic_and_hook.core_thesis = '拆解脂皮使用珀莱雅源力2.0出现红疹反馈的个体差异与选购自检标准。';
      b.audit_meta.evidence_refs = (b.audit_meta.evidence_refs || []).map((r) => (r === 'EV-04-clarins_double_serum' ? 'EV-04-proya_source_power' : r));
    }
    if (b.topic_id === 'FX-20261227-B04-01' && b.product_and_ammo?.primary_sku?.sku_id === 'galenic_vc_serum') {
      b.audit_meta.evidence_refs = (b.audit_meta.evidence_refs || []).filter((r) => r !== 'EV-02-005');
      if (b.audit_meta.evidence_refs.length === 1) b.audit_meta.evidence_refs.unshift('EV-01-SEARCH-020');
      if (b.product_and_ammo?.ammo_pack?.benchmark_refs) {
        b.product_and_ammo.ammo_pack.benchmark_refs = b.product_and_ammo.ammo_pack.benchmark_refs.filter((r) => r.ev_id !== 'EV-02-005');
      }
    }
    const stripCliche = (s) => String(s || '').replace(/[（(]\s*(?:嚼碎喂饭|喂饭版)\s*[）)]/g, '').replace(/(?:嚼碎喂饭|喂饭版|一分钟速通|一分钟看懂|保姆级喂饭|手把手喂饭|一篇讲清|一篇说透|一篇看懂|全网最全)[!！:：·\s]*/g, '').trim();
    if (b.topic_and_hook) {
      b.topic_and_hook.title_directions = (b.topic_and_hook.title_directions || []).map(stripCliche);
      if (b.topic_and_hook.ctr_hook) {
        b.topic_and_hook.ctr_hook.core_hook = stripCliche(b.topic_and_hook.ctr_hook.core_hook);
        b.topic_and_hook.ctr_hook.sub_hook = stripCliche(b.topic_and_hook.ctr_hook.sub_hook);
      }
    }
    return b;
  });
}

function loadFixture20261227() {
  const sig = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/inbox/2026-12-27/cleaned-signals.json'), 'utf8'));
  const oppPack = JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/opportunity-pack.json'), 'utf8'));
  const shared = loadSharedProfiles({ fuxiRoot: FUXI_ROOT });
  const mems = loadBloggerMemories({
    fuxiRoot: FUXI_ROOT,
    verticalConfig: VERTICAL_CONFIG,
    sharedSnapshot: shared.ok ? shared.snapshot : null,
    includeSnapshotOnlyAccounts: false,
    includeInactive: true,
  });
  const cleanV3 = sanitizeLegacy20261227MockBriefs(
    JSON.parse(fs.readFileSync(path.join(FUXI_ROOT, 'data/runs/2026-12-27/topics-briefs.json'), 'utf8')).briefs
      .map((b) => convertLegacyV2BriefToV3(b, { bloggerMemories: mems, cleanedSignals: sig }))
  );
  return { sig, oppPack, mems, cleanV3 };
}

describe('Moonshot kimi-k3.2-flash & 3-tier LLM failover chain', () => {
  it('resolves moonshot/kimi alias/kimi-k3.2-flash and deepseek-flash configs with exact limits', () => {
    const byEnv = resolveLlmApiConfig({}, { MOONSHOT_API_KEY: 'sk-ms-test-key' });
    assert.equal(byEnv.provider, 'moonshot');
    assert.equal(byEnv.baseUrl, 'https://api.moonshot.cn/v1');
    assert.equal(byEnv.apiKey, 'sk-ms-test-key');
    assert.equal(byEnv.model, 'kimi-k3.2-flash');
    assert.equal(byEnv.isReasoningModel, true);
    assert.equal(byEnv.omitTemperature, true);
    assert.equal(byEnv.maxTokens, 32768);
    assert.equal(byEnv.timeoutMs, 300_000);

    const byAlias = resolveLlmApiConfig({ provider: 'kimi', model: 'kimi-k3.2-flash' }, { KIMI_API_KEY: 'sk-ms-alias' });
    assert.equal(byAlias.provider, 'moonshot');
    assert.equal(byAlias.baseUrl, 'https://api.moonshot.cn/v1');
    assert.equal(byAlias.apiKey, 'sk-ms-alias');
    assert.equal(byAlias.omitTemperature, true);
    assert.equal(byAlias.maxTokens, 32768);

    const byUrl = resolveLlmApiConfig({ baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'sk-ms-url', model: 'kimi-k3.2-flash' }, { DEEPSEEK_API_KEY: 'sk-ds' });
    assert.equal(byUrl.provider, 'moonshot');
    assert.equal(byUrl.apiKey, 'sk-ms-url');

    const dsFlash = resolveLlmApiConfig({ provider: 'deepseek', model: 'deepseek-flash', apiKey: 'sk-ds-flash' }, {});
    assert.equal(dsFlash.provider, 'deepseek');
    assert.equal(dsFlash.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(dsFlash.model, 'deepseek-flash');
    assert.equal(dsFlash.maxTokens, 16384);
    assert.equal(dsFlash.timeoutMs, 300_000);
    assert.equal(dsFlash.omitTemperature, false);
  });

  it('resolves isolated 3-tier failover chain without key/baseUrl bleed and deduplicates tiers', () => {
    const env = {
      FUXI_LLM_PROVIDER: 'moonshot',
      FUXI_LLM_BASE_URL: 'https://api.moonshot.cn/v1',
      FUXI_LLM_MODEL: 'kimi-k3.2-flash',
      MOONSHOT_API_KEY: 'sk-ms-primary',
      FUXI_LLM_FALLBACK_PROVIDER: 'gemini_native',
      FUXI_LLM_FALLBACK_BASE_URL: 'https://api.pytn.blog/v1beta',
      FUXI_LLM_FALLBACK_API_KEY: 'sk-relay-tier2',
      FUXI_LLM_FALLBACK_MODEL: 'gemini-4-neon',
      FUXI_LLM_FALLBACK2_PROVIDER: 'deepseek',
      FUXI_LLM_FALLBACK2_MODEL: 'deepseek-flash',
      DEEPSEEK_API_KEY: 'sk-ds-tier3',
    };
    const primary = resolveLlmApiConfig({}, env);
    assert.equal(primary.provider, 'moonshot');
    assert.equal(primary.apiKey, 'sk-ms-primary');

    const chain = resolveFallbackLlmApiChain(null, env, primary);
    assert.equal(chain.length, 2);
    assert.equal(chain[0].provider, 'gemini_native');
    assert.equal(chain[0].baseUrl, 'https://api.pytn.blog/v1beta');
    assert.equal(chain[0].apiKey, 'sk-relay-tier2');
    assert.equal(chain[0].model, 'gemini-4-neon');
    assert.equal(chain[1].provider, 'deepseek');
    assert.equal(chain[1].baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(chain[1].apiKey, 'sk-ds-tier3');
    assert.equal(chain[1].model, 'deepseek-flash');

    const first = resolveFallbackLlmApiConfig(null, env, primary);
    assert.deepEqual(first, chain[0]);

    // CLI-style explicit specs WITHOUT apiKey must inherit matching FUXI_LLM_FALLBACK*_API_KEY
    const cliChain = resolveFallbackLlmApiChain(
      [
        { provider: 'gemini_native', baseUrl: 'https://api.pytn.blog/v1beta', model: 'gemini-4-neon' },
        { provider: 'deepseek', model: 'deepseek-flash' },
      ],
      env,
      primary
    );
    assert.equal(cliChain.length, 2);
    assert.equal(cliChain[0].provider, 'gemini_native');
    assert.equal(cliChain[0].apiKey, 'sk-relay-tier2');
    assert.equal(cliChain[1].provider, 'deepseek');
    assert.equal(cliChain[1].apiKey, 'sk-ds-tier3');

    // Explicit spec with a DIFFERENT provider must NOT steal FUXI_LLM_FALLBACK_API_KEY
    const diffProvChain = resolveFallbackLlmApiChain(
      [{ provider: 'deepseek', model: 'deepseek-flash' }],
      { ...env, FUXI_LLM_FALLBACK_DISABLE: '1' },
      primary
    );
    assert.equal(diffProvChain.length, 1);
    assert.equal(diffProvChain[0].provider, 'deepseek');
    assert.equal(diffProvChain[0].apiKey, 'sk-ds-tier3');

    // Auto-append deepseek-flash safety net when primary is moonshot and FALLBACK2 is absent
    const envNoFb2 = { ...env };
    delete envNoFb2.FUXI_LLM_FALLBACK2_PROVIDER;
    delete envNoFb2.FUXI_LLM_FALLBACK2_MODEL;
    const autoChain = resolveFallbackLlmApiChain(null, envNoFb2, primary);
    assert.equal(autoChain.length, 2);
    assert.equal(autoChain[1].provider, 'deepseek');
    assert.equal(autoChain[1].model, 'deepseek-flash');

    // FUXI_LLM_FALLBACK_DISABLE=1 suppresses implicit deepseek auto-append
    const disabledChain = resolveFallbackLlmApiChain(null, { ...envNoFb2, FUXI_LLM_FALLBACK_DISABLE: '1' }, primary);
    assert.equal(disabledChain.length, 1);
    assert.equal(disabledChain[0].provider, 'gemini_native');

    // Deduplicates if fallback repeats primary when primary has an API key
    const dupChain = resolveFallbackLlmApiChain(
      [
        { provider: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'sk-ms-primary', model: 'kimi-k3.2-flash' },
        { provider: 'gemini_native', baseUrl: 'https://api.pytn.blog/v1beta', apiKey: 'sk-relay-tier2', model: 'gemini-4-neon' },
      ],
      { ...envNoFb2, FUXI_LLM_FALLBACK_DISABLE: '1' },
      primary
    );
    assert.equal(dupChain.length, 1);
    assert.equal(dupChain[0].model, 'gemini-4-neon');
  });

  it('executes full 3-tier failover (kimi-k3.2-flash -> gemini-4-neon -> deepseek-flash) keeping shared prefix on moonshot and <18KB lane scope on gemini_native', async () => {
    const { sig, oppPack, mems, cleanV3 } = loadFixture20261227();
    assert.ok(mems.length >= 3);
    const tier2Blogger = mems[1].blogger_id;
    const tier3Blogger = mems[2].blogger_id;
    const seenMoonshotBodies = [];
    const seenGeminiSizes = [];

    const res = await synthesizeWithLlm({
      opportunityPack: oppPack,
      bloggerMemories: mems,
      cleanedSignals: sig,
      verticalConfig: VERTICAL_CONFIG,
      date: '2026-12-27',
      mode: 'llm',
      apiConfig: { provider: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'sk-ms-test', model: 'kimi-k3.2-flash' },
      fallbackApiConfigs: [
        { provider: 'gemini_native', baseUrl: 'https://relay.example/v1beta', apiKey: 'relay-key', model: 'gemini-4-neon' },
        { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'ds-key', model: 'deepseek-flash' },
      ],
      batchStrategy: 'parallel',
      concurrency: 5,
      staggerMs: 0,
      maxRetries: 0,
      llmFetcher: async (reqBody, _attempt, info) => {
        const mem = info.batchMemories[0];
        if (info.provider === 'moonshot') {
          seenMoonshotBodies.push(reqBody);
          assert.equal(reqBody.temperature, undefined, 'kimi-k3.2-flash must omit temperature');
          assert.equal(reqBody.stream_options, undefined, 'kimi-k3.2-flash non-stream must omit stream_options');
          assert.equal(reqBody.max_tokens, 32768, 'kimi-k3.2-flash must request max_tokens >= 32768');
          assert.equal(reqBody.model, 'kimi-k3.2-flash');
          if (mem.blogger_id === tier2Blogger || mem.blogger_id === tier3Blogger) {
            throw new Error('simulated moonshot outage sk-ms-secret123456');
          }
        } else if (info.provider === 'gemini_native') {
          seenGeminiSizes.push(reqBody.contents[0].parts[0].text.length);
          if (mem.blogger_id === tier3Blogger) {
            throw new Error('simulated gemini relay outage key=AIzaSecret');
          }
          const mine = JSON.parse(JSON.stringify(cleanV3.filter((b) => b.production.blogger_id === mem.blogger_id)));
          return {
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ briefs: mine }) }] } }],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, totalTokenCount: 1500 },
          };
        }
        const mine = JSON.parse(JSON.stringify(cleanV3.filter((b) => b.production.blogger_id === mem.blogger_id)));
        return {
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ briefs: mine }) } }],
          usage: { prompt_tokens: 900, completion_tokens: 450, total_tokens: 1350 },
        };
      },
    });

    assert.equal(seenMoonshotBodies.length, mems.length);
    assert.ok(seenGeminiSizes.length >= 1);
    for (const sz of seenGeminiSizes) {
      assert.ok(sz < 18000, `gemini_native prompt length ${sz} must stay < 18000`);
    }
    const moonshotCtx = JSON.parse(seenMoonshotBodies[0].messages[1].content);
    assert.ok(
      moonshotCtx.evidence_pool.verified_skus_04.length > 15,
      `moonshot should keep shared un-scoped pool for prefix caching (got ${moonshotCtx.evidence_pool.verified_skus_04.length})`
    );
    assert.equal(res.report.allPassed, true);
    assert.equal(res.autoRepaired, false);
    assert.equal(res.briefs.length, 15);
    assert.equal(res.llmMeta.provider, 'moonshot');
    assert.equal(res.llmMeta.model, 'kimi-k3.2-flash');
    assert.equal(res.llmMeta.fallbackUsed, true);
    assert.equal(res.llmMeta.fallbackBatches.length, 2);
    assert.equal(res.llmMeta.fallbackChain.length, 2);
    assert.deepEqual(res.llmMeta.fallbackChain.map((f) => f.model), ['gemini-4-neon', 'deepseek-flash']);
    assert.equal(res.llmMeta.fallbackEvents.filter((e) => e.tier === 2 && e.ok).length, 1);
    assert.equal(res.llmMeta.fallbackEvents.filter((e) => e.tier === 2 && !e.ok).length, 1);
    assert.equal(res.llmMeta.fallbackEvents.filter((e) => e.tier === 3 && e.ok).length, 1);
    assert.equal(JSON.stringify(res.llmMeta.fallbackEvents).includes('secret123456'), false);
    assert.equal(JSON.stringify(res.llmMeta.fallbackEvents).includes('AIzaSecret'), false);
  });

  it('auto-promotes tier-2 gemini-4-neon with tier-3 deepseek-flash when MOONSHOT_API_KEY is missing', async () => {
    const { sig, oppPack, mems, cleanV3 } = loadFixture20261227();
    const savedEnv = {
      MOONSHOT_API_KEY: process.env.MOONSHOT_API_KEY,
      KIMI_API_KEY: process.env.KIMI_API_KEY,
      FUXI_LLM_API_KEY: process.env.FUXI_LLM_API_KEY,
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    };
    const origFetch = globalThis.fetch;
    const calledUrls = [];

    delete process.env.MOONSHOT_API_KEY;
    delete process.env.KIMI_API_KEY;
    delete process.env.FUXI_LLM_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;

    const failOverBlogger = mems[1];

    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      calledUrls.push(urlStr);
      assert.equal(urlStr.includes('moonshot.cn'), false, 'must never call Moonshot when API key is missing');
      const body = JSON.parse(init.body);
      const userText = urlStr.includes('/v1beta') ? body.contents[0].parts[0].text : body.messages[1].content;
      const targetMem = mems.find((m) => userText.includes(m.blogger_id));
      assert.ok(targetMem, 'request payload must include blogger_id');
      if (urlStr.includes('/v1beta')) {
        assert.ok(userText.length < 18000, `auto-promoted gemini_native prompt length ${userText.length} must stay < 18000`);
        if (targetMem.blogger_id === failOverBlogger.blogger_id) {
          return new Response('relay temporary 500', { status: 500, headers: { 'content-type': 'text/plain' } });
        }
        const mine = JSON.parse(JSON.stringify(cleanV3.filter((b) => b.production.blogger_id === targetMem.blogger_id)));
        return new Response(
          JSON.stringify({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ briefs: mine }) }] } }],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, totalTokenCount: 1500 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('api.deepseek.com')) {
        assert.equal(body.model, 'deepseek-flash');
        const mine = JSON.parse(JSON.stringify(cleanV3.filter((b) => b.production.blogger_id === targetMem.blogger_id)));
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ briefs: mine }) } }],
            usage: { prompt_tokens: 900, completion_tokens: 450, total_tokens: 1350 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    };

    try {
      const res = await synthesizeWithLlm({
        opportunityPack: oppPack,
        bloggerMemories: mems,
        cleanedSignals: sig,
        verticalConfig: VERTICAL_CONFIG,
        date: '2026-12-27',
        mode: 'llm',
        apiConfig: { provider: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3.2-flash' },
        fallbackApiConfigs: [
          { provider: 'gemini_native', baseUrl: 'https://relay.example/v1beta', apiKey: 'relay-key', model: 'gemini-4-neon' },
          { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'ds-key', model: 'deepseek-flash' },
        ],
        batchStrategy: 'parallel',
        concurrency: 5,
        staggerMs: 0,
        maxRetries: 0,
        strictEditorialChecks: false,
        verbose: false,
      });

      assert.equal(res.report.allPassed, true);
      assert.equal(res.autoRepaired, false);
      assert.deepEqual(res.llmMeta.promotedFromPrimary, {
        provider: 'moonshot',
        model: 'kimi-k3.2-flash',
        reason: 'missing_api_key',
      });
      assert.equal(res.llmMeta.provider, 'gemini_native');
      assert.equal(res.llmMeta.model, 'gemini-4-neon');
      assert.equal(res.llmMeta.fallbackUsed, true);
      assert.equal(res.llmMeta.fallbackChain.length, 1);
      assert.equal(res.llmMeta.fallbackChain[0].provider, 'deepseek');
      assert.equal(res.llmMeta.fallbackChain[0].model, 'deepseek-flash');
      assert.equal(calledUrls.some((u) => u.includes('moonshot.cn')), false);
      assert.equal(calledUrls.some((u) => u.includes('relay.example/v1beta')), true);
      assert.equal(calledUrls.some((u) => u.includes('api.deepseek.com')), true);
    } finally {
      globalThis.fetch = origFetch;
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
