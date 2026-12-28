# 伏羲（`fuxi`）→ 赫尔墨斯（`hermes`）标准工单契约 `v3.0`（冻结版）

> 本文档为双脑解耦后的正式唯一契约规范：伏羲只负责爆款语义、博主匹配、查重、去商单与弹药配齐；赫尔墨斯全权负责蓝图路由、视觉轮换、白底图盘点与渲染生产。

---

## 一、交付路径与边界铁律

- **落盘路径**：`/Users/kun/antigravity/fuxi/outbox/<YYYY-MM-DD>/topics-briefs.json`
- **已彻底移除的越权字段**（`v3.0` 工单严禁出现）：
  - `recommended_skin_id`
  - `recommended_cover_mode`
  - `recommended_template`（旧 `T1–T9 / V1–V3` 视觉代号）
  - `asset_completeness`（本地白底图库存盘点交还 Hermes）
  - `cover_ctr_hook` / `hero_visual_subject` / `cover_hook_directions`（禁止任何颜色、位置、横幅、皮肤名等排版指令）
- **Hermes 消费职责**：
  1. 将 `content_archetype` + `interaction_goal` 映射到 Hermes 私有全量已学蓝图库并完成视觉轮换；
  2. 结合本地商品图库同时检查 `primary_sku` 与结构化 `secondary_skus`（缺图自主派单或降级模板）；
  3. 按最终选中模板的字数/构图规则改写 `ctr_hook.core_hook`；
  4. 遇高 VBS 新题型无精确模板覆盖时自行触发模板学习单。

---

## 二、纯语义枚举定义

| 字段 | 枚举值与含义 |
| :--- | :--- |
| **`content_archetype`**（8） | `myth_bust_correction`（反常识辟谣/纠错）、`dual_sku_pk`（双品/多品/贵替平替横评 PK，强制 `secondary_skus.length >= 1`）、`single_sku_deep_review`（单品深度祛魅/实测）、`ingredient_decision_guide`（成分/浓度/肤质选型）、`routine_step_tutorial`（步骤跟练/搭配防搓泥）、`curated_rank_list`（红黑榜/避雷清单）、`pain_qa_diagnosis`（痛点问诊/Q&A/素人求助）、`version_upgrade_audit`（新旧版改版/真假核查） |
| **`interaction_goal`**（3） | `comment_debate`（冲评论争议/站队）、`save_utility`（冲收藏清单/选型表）、`search_intent`（吃精准品牌/版本/搭配搜索词） |
| **`ctr_hook.trigger_type`**（6） | `fear_myth_bust`、`habit_reversal`、`compare_verdict`、`pain_qa_empathy`、`single_product_verdict`、`list_shortcut` |
| **`secondary_skus[].role`**（5） | `direct_competitor`（同品类正面 PK）、`price_alternative`（平替/贵替）、`version_variant`（同品浓度/新旧版/滋润清爽版）、`routine_partner`（搭配搭档）、`negative_control`（反面踩雷对照） |
| **`production.slot_role`**（3） | `positioning_anchor`、`wild_viral_breakout`、`commercial_shell_borrow` |
| **`production.priority`**（3） | `P0`、`P1`、`P2` |

---

## 三、五区块 TypeScript 契约

```ts
export interface FuxiOutboxV3 {
  schema_version: '3.0';
  generatedAt: string;
  date: string;
  engineVersion: string; // "fuxi-v3.0 / VBS-v3.0"
  vertical: string;
  format: 'image_text';
  commercialMode: 'organic_only';
  qaPassed: boolean;
  passedGates: string;   // "12/12"
  totalBriefs: number;
  briefs: FuxiBriefV3[];
}

export interface FuxiBriefV3 {
  schema_version: '3.0';
  topic_id: string;

  /** ① 排产与归属 */
  production: {
    date: string;
    blogger_id: string;
    blogger_name: string;
    track_id: string;
    priority: 'P0' | 'P1' | 'P2';
    slot_role: 'positioning_anchor' | 'wild_viral_breakout' | 'commercial_shell_borrow';
    vertical: string;
    format: 'image_text';
    commercial_mode: 'organic_only';
    effective_keywords: string[];
    dynamic_keywords_used: string[];
  };

  /** ② 选题逻辑与点击钩子（纯语义，不含排版/颜色/位置/皮肤名） */
  topic_and_hook: {
    content_archetype: string;
    interaction_goal: string;
    mix_bucket: string;
    viral_mechanism: string;
    search_core_query: string;
    core_angle: string;
    angle_stance: string;
    core_thesis: string; // <= 140 字，无逐页剧本
    persona_fit_reason: string;
    title_directions: string[]; // 2-3 条，每条 <= 20 字
    ctr_hook: {
      trigger_type: string;
      core_hook: string;            // 6-12 字核心点击钩子语义
      sub_hook: string;             // <= 18 字副钩子语义，可为空串
      must_show_entities: string[]; // 1-4 个画面必现产品/成分/争议对象实体名
      no_face_adapted: boolean;     // 是否已将露脸/露嘴素人痛点转译为无露脸选题
      source_hook_pattern: string;
    };
  };

  /** ③ 产品与实采弹药（无 asset_completeness） */
  product_and_ammo: {
    primary_sku: {
      sku_id: string;
      name: string;
      brand: string;
      category: string;
      price_tier: string;
    };
    secondary_skus: Array<{
      sku_id: string | null; // 命中伏羲 SKU 库给标准 ID；变体或库外对照品为 null
      name: string;
      role: 'direct_competitor' | 'price_alternative' | 'version_variant' | 'routine_partner' | 'negative_control';
    }>;
    ammo_pack: {
      verified_pain_points: string[];
      version_controversy: string[];
      real_reader_questions: string[];
      benchmark_refs: Array<{
        ev_id: string;
        title: string;
        note_url: string;
        likes: number | null;
        slr: number | null;
        why_ref: string;
      }>;
    };
  };

  /** ④ 合规与拍摄红线（纯物理边界，无皮肤 ID） */
  boundaries: {
    compliance_notes: string;
    shooting_boundaries: {
      no_face: boolean;
      home_only: boolean;
      allow_hands_or_desk_realshot: boolean;
      avoid_acid: boolean;
      hard_rules: string[];
    };
    boundary_check_note: string;
  };

  /** ⑤ 审计附表 */
  audit_meta: {
    vbs_v3: { total: number; E: number; H: number; S: number; I: number; P: number; M: number };
    ad_risk: {
      level: 'clean' | 'gray_zone';
      score: number;
      reasons: Array<string | { rule_id?: string; dimension?: string; detail?: string }>;
      requires_manual_review: boolean;
    };
    query_evidence: {
      source: string;
      search_note_count_30d: number | null;
      supply_band: string;
      top1_likes: number | null;
      top1_slr: number | null;
      top5_median_slr: number | null;
      paid_rate_top5: number | null;
      lowfan_hit_500: boolean | null;
    };
    history_dedup_check: {
      checked_history_count: number;
      max_title_similarity: number;
      last_same_sku_days_ago: number | null;
      conclusion: string;
    };
    target_gates: {
      likes_target: string;
      wcm_gate: string;
      slr_or_comment_gate: string;
    };
    evidence_refs: string[];
  };
}
```

---

## 四、可空字段与边界说明

- `product_and_ammo.secondary_skus[].sku_id`：可为 `null`（如「优斐斯 5% 传明酸精华液」「玉泽白罐油敏款」等库外变体），但 `name` 与 `role` 必填。
- `audit_meta.query_evidence.*`（除 `source` / `supply_band`）、`history_dedup_check.last_same_sku_days_ago`、`benchmark_refs[].likes` / `slr` 允许为 `null`。
- `hard_ad_rejected` 不会进入 `outbox/`。
- `showme` 暂不改造；未来启用时请按本 `v3.0` 五区块契约直接接入。
