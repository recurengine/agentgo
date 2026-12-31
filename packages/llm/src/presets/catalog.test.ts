import { describe, expect, it } from 'vitest';
import {
  BUNDLED_PRESET_CATALOG,
  findPreset,
  presetDefaults,
  searchPresets,
  validatePresetCatalog,
} from './catalog.js';
import { oauthProviderForPreset } from './oauth.js';
import type { ProviderPreset } from './types.js';

function preset(overrides: Partial<ProviderPreset> = {}): ProviderPreset {
  return {
    presetId: 'demo',
    name: 'Demo',
    category: 'official',
    keywords: ['demo'],
    regions: [
      {
        regionId: 'global',
        name: '默认',
        endpoints: [
          { protocol: 'anthropic_messages', baseUrl: 'https://api.example.com' },
        ],
      },
    ],
    models: [
      {
        modelId: 'demo-model',
        upstreamModelId: 'demo-model',
        capabilities: {
          toolCalling: true,
          vision: false,
          reasoning: false,
          contextWindow: 128_000,
          effortLevels: ['low', 'medium', 'high'],
        },
        bindings: [{ protocol: 'anthropic_messages' }],
      },
    ],
    ...overrides,
  };
}

describe('[provider-catalogs/bundled-fallback] 内置预设目录', () => {
  it('目录结构合法且覆盖厂商/中转站/多地区', () => {
    expect(validatePresetCatalog(BUNDLED_PRESET_CATALOG)).toEqual([]);
    expect(BUNDLED_PRESET_CATALOG.presets.length).toBeGreaterThanOrEqual(30);
    const ids = new Set(BUNDLED_PRESET_CATALOG.presets.map((item) => item.presetId));
    for (const id of ['anthropic', 'openai', 'google', 'deepseek', 'qwen', 'kimi', 'glm', 'openrouter', 'siliconflow']) {
      expect(ids.has(id)).toBe(true);
    }
    const multiRegion = BUNDLED_PRESET_CATALOG.presets.filter(
      (item) => item.regions.length > 1,
    );
    expect(multiRegion.length).toBeGreaterThanOrEqual(4);
    const domesticMultiRegion = multiRegion.filter(
      (item) =>
        item.presetId !== 'qwencloud' &&
        item.presetId !== 'byteplus' &&
        item.presetId !== 'aws-bedrock',
    );
    expect(
      domesticMultiRegion.every((item) => item.regions.some((region) => region.regionId === 'cn')),
    ).toBe(true);
    expect(multiRegion.some((item) => item.presetId === 'qwencloud' && item.regions.length === 4)).toBe(
      true,
    );
    expect(multiRegion.some((item) => item.presetId === 'byteplus' && item.regions.length === 2)).toBe(
      true,
    );
  });

  it('DeepSeek 使用官网当前模型与三种协议端点', () => {
    const deepseek = findPreset(BUNDLED_PRESET_CATALOG.presets, 'deepseek');
    expect(deepseek).not.toBeNull();
    if (deepseek === null) return;
    const endpoints = deepseek.regions[0]?.endpoints ?? [];
    expect(endpoints).toEqual(
      expect.arrayContaining([
        { protocol: 'anthropic_messages', baseUrl: 'https://api.deepseek.com/anthropic' },
        { protocol: 'openai_chat', baseUrl: 'https://api.deepseek.com' },
        { protocol: 'openai_responses', baseUrl: 'https://api.deepseek.com' },
      ]),
    );
    expect(deepseek.models.map((model) => model.modelId)).toEqual([
      'deepseek-flash',
      'deepseek-v4-pro',
    ]);
    expect(deepseek.models.map((model) => model.capabilities.contextWindow)).toEqual([
      1_000_000, 1_000_000,
    ]);
  });

  it('按名称、中文关键词与域名搜索', () => {
    const presets = BUNDLED_PRESET_CATALOG.presets;
    expect(searchPresets(presets, 'kimi').map((item) => item.presetId)).toContain('kimi');
    expect(searchPresets(presets, '月之暗面').map((item) => item.presetId)).toContain('kimi');
    expect(searchPresets(presets, 'openrouter.ai').map((item) => item.presetId)).toContain(
      'openrouter',
    );
    expect(findPreset(presets, 'not-exists')).toBeNull();
  });
});

describe('[custom-providers/create-from-preset] 预设目录校验', () => {
  it('拒绝重复 presetId、重复协议与非法 baseUrl', () => {
    const duplicate = preset({ presetId: 'demo' });
    expect(
      validatePresetCatalog({ presets: [duplicate, duplicate] }),
    ).toEqual(expect.arrayContaining([expect.stringContaining('duplicate presetId')]));

    const duplicateProtocol = preset();
    duplicateProtocol.regions[0]?.endpoints.push({
      protocol: 'anthropic_messages',
      baseUrl: 'https://api.example.com',
    });
    expect(validatePresetCatalog({ presets: [duplicateProtocol] })).toEqual(
      expect.arrayContaining([expect.stringContaining('duplicate protocol')]),
    );

    const badUrl = preset();
    const badEndpoint = badUrl.regions[0]?.endpoints[0];
    if (badEndpoint !== undefined) {
      badEndpoint.baseUrl = 'ftp://api.example.com';
    }
    expect(validatePresetCatalog({ presets: [badUrl] })).toEqual(
      expect.arrayContaining([expect.stringContaining('http(s)')]),
    );
  });

  it('拒绝没有端点对应协议的模型绑定', () => {
    const candidate = preset();
    candidate.models[0]?.bindings.push({ protocol: 'openai_chat' });
    expect(validatePresetCatalog({ presets: [candidate] })).toEqual(
      expect.arrayContaining([expect.stringContaining('has no endpoint')]),
    );
  });
});

describe('预设默认模型与思考强度', () => {
  it('接受预设内模型与其支持的思考强度', () => {
    expect(
      validatePresetCatalog({
        presets: [
          preset({ defaultModelId: 'demo-model', defaultEffort: 'medium' }),
        ],
      }),
    ).toEqual([]);
    expect(
      presetDefaults(preset({ defaultModelId: 'demo-model', defaultEffort: 'high' })),
    ).toEqual({ modelId: 'demo-model', effort: 'high' });
  });

  it('拒绝不存在的默认模型与不支持的思考强度', () => {
    const errors = validatePresetCatalog({
      presets: [
        preset({ defaultModelId: 'missing', defaultEffort: 'xhigh' }),
      ],
    });
    expect(errors).toContain('preset demo: defaultModelId missing is not a model in this preset');
    expect(errors).toContain('preset demo: defaultEffort xhigh is not supported by model demo-model');
    expect(presetDefaults(preset())).toEqual({});
  });
});

describe('[provider-catalogs/preset-endpoint-invalid] 预设端点字段校验', () => {
  it('接受合法的鉴权与请求定制字段', () => {
    const valid = preset();
    const endpoint = valid.regions[0]?.endpoints[0];
    if (endpoint !== undefined) {
      Object.assign(endpoint, {
        authStyle: 'header',
        authHeader: 'api-key',
        headers: { 'X-Tenant': 'demo' },
        query: { 'api-version': '2024-10-21' },
        extraBody: { temperature: 0.2 },
        allowLoopback: true,
      });
    }
    expect(validatePresetCatalog({ presets: [valid] })).toEqual([]);
  });

  it('拒绝 header 缺少 authHeader 与 extraBody 覆盖协议字段', () => {
    const missingHeader = preset();
    const headerEndpoint = missingHeader.regions[0]?.endpoints[0];
    if (headerEndpoint !== undefined) {
      headerEndpoint.authStyle = 'header';
    }
    expect(validatePresetCatalog({ presets: [missingHeader] })).toEqual(
      expect.arrayContaining([expect.stringContaining('authHeader is required')]),
    );

    const reservedBody = preset();
    const bodyEndpoint = reservedBody.regions[0]?.endpoints[0];
    if (bodyEndpoint !== undefined) {
      bodyEndpoint.authStyle = 'none';
      bodyEndpoint.extraBody = { model: 'evil' };
    }
    expect(validatePresetCatalog({ presets: [reservedBody] })).toEqual(
      expect.arrayContaining([expect.stringContaining('extraBody field model is reserved')]),
    );
  });
});

describe('[provider-catalogs/plan-variant-family] 预设族与版本标签', () => {
  function familyPresets(): ProviderPreset[] {
    return [
      preset({
        presetId: 'demo-payg',
        name: 'Demo 按量',
        familyId: 'demo',
        familyName: 'Demo',
        variantLabel: '按量',
      }),
      preset({
        presetId: 'demo-coding-plan',
        name: 'Demo Coding Plan',
        familyId: 'demo',
        familyName: 'Demo',
        variantLabel: 'Coding Plan',
      }),
    ];
  }

  it('同族版本可共享 familyId 并使用不同 variantLabel', () => {
    const presets = familyPresets();
    expect(validatePresetCatalog({ presets })).toEqual([]);
    expect(presets.map((item) => item.familyId)).toEqual(['demo', 'demo']);

    const results = searchPresets(presets, 'coding plan');
    expect(results.map((item) => item.presetId)).toEqual(['demo-coding-plan']);
    expect(searchPresets(presets, 'demo')).toHaveLength(2);
  })

  it('拒绝同族重复版本、混用类别与多成员缺失版本标签', () => {
    const duplicate = familyPresets();
    duplicate[1] = { ...duplicate[1]!, variantLabel: '按量' };
    expect(validatePresetCatalog({ presets: duplicate })).toEqual(
      expect.arrayContaining([expect.stringContaining('duplicate variantLabel')]),
    );

    const mixed = familyPresets();
    mixed[1] = { ...mixed[1]!, category: 'aggregator' };
    expect(validatePresetCatalog({ presets: mixed })).toEqual(
      expect.arrayContaining([expect.stringContaining('mixes categories')]),
    );

    const missing = familyPresets();
    delete missing[1]!.variantLabel;
    expect(validatePresetCatalog({ presets: missing })).toEqual(
      expect.arrayContaining([expect.stringContaining('requires variantLabel')]),
    );
  })
})

describe('[provider-catalogs/plan-variant-endpoints] 套餐预设端点隔离', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const endpointsOf = (id: string) =>
    findPreset(presets, id)?.regions.flatMap((region) =>
      region.endpoints.map((endpoint) => endpoint.baseUrl),
    ) ?? [];

  it('百度千帆按量与套餐预设不混用端点', () => {
    expect(endpointsOf('baidu-qianfan')).toEqual(['https://qianfan.baidubce.com/v2']);
    expect(endpointsOf('baidu-qianfan-coding-plan')).toEqual([
      'https://qianfan.baidubce.com/anthropic/coding',
    ]);
    expect(endpointsOf('baidu-qianfan-token-plan')).toEqual([
      'https://qianfan.baidubce.com/anthropic/tokenplan/personal',
    ]);
  });

  it('火山方舟按量、Agent Plan 与 Coding Plan 各自只包含本套餐端点', () => {
    expect(endpointsOf('volcengine-doubao')).toEqual([
      'https://ark.cn-beijing.volces.com/api/compatible',
      'https://ark.cn-beijing.volces.com/api/v3',
    ]);
    expect(endpointsOf('volcengine-agent-plan')).toEqual([
      'https://ark.cn-beijing.volces.com/api/plan',
    ]);
    expect(endpointsOf('volcengine-coding-plan')).toEqual([
      'https://ark.cn-beijing.volces.com/api/coding',
    ]);
  });

  it('腾讯 TokenHub 按量与 Token Plan 不混用端点', () => {
    expect(endpointsOf('tencent-tokenhub')).toEqual(['https://api.lkeap.cloud.tencent.com/v1']);
    expect(endpointsOf('tencent-token-plan')).toEqual([
      'https://api.lkeap.cloud.tencent.com/plan/anthropic',
    ]);
    expect(endpointsOf('tencent-token-plan-enterprise-pro')).toEqual([
      'https://tokenhub.tencentmaas.com/plan/anthropic',
    ]);
  });

  it('阶跃星辰按量只含 OpenAI 兼容端点，Step Plan 含套餐端点', () => {
    expect(endpointsOf('stepfun')).toEqual([
      'https://api.stepfun.com/v1',
      'https://api.stepfun.ai/v1',
    ]);
    expect(endpointsOf('stepfun-step-plan')).toEqual([
      'https://api.stepfun.com/step_plan',
      'https://api.stepfun.com/step_plan/v1',
      'https://api.stepfun.ai/step_plan',
      'https://api.stepfun.ai/step_plan/v1',
    ]);
  })
})

describe('[provider-catalogs/preset-batch-one-endpoints] 首批扩展厂商预设', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const endpointsOf = (id: string) =>
    findPreset(presets, id)?.regions.flatMap((region) => region.endpoints) ?? [];
  const baseUrlsOf = (id: string) => endpointsOf(id).map((endpoint) => endpoint.baseUrl);

  it('覆盖首批厂商并声明官方端点与默认模型', () => {
    for (const id of [
      'mimo',
      'hunyuan',
      'longcat',
      'streamlake',
      'astron',
      'bailing',
      'moark',
      'qwencloud',
      'byteplus',
    ]) {
      const item = findPreset(presets, id);
      expect(item, id).not.toBeNull();
      expect(item?.defaultModelId, id).toBeTruthy();
      expect(item?.models.some((model) => model.modelId === item.defaultModelId), id).toBe(true);
    }

    expect(baseUrlsOf('mimo')).toEqual(
      expect.arrayContaining([
        'https://api.xiaomimimo.com/anthropic',
        'https://api.xiaomimimo.com/v1',
      ]),
    );
    expect(baseUrlsOf('hunyuan')).toEqual(
      expect.arrayContaining([
        'https://api.hunyuan.cloud.tencent.com/anthropic',
        'https://api.hunyuan.cloud.tencent.com/v1',
      ]),
    );
    expect(baseUrlsOf('longcat')).toEqual(
      expect.arrayContaining([
        'https://api.longcat.chat/anthropic',
        'https://api.longcat.chat/openai/v1',
      ]),
    );
    expect(baseUrlsOf('streamlake')).toEqual(
      expect.arrayContaining([
        'https://wanqing.streamlakeapi.com/api/gateway/v1/endpoints',
        'https://vanchin.streamlake.ai/api/gateway/v1/endpoints',
      ]),
    );
    expect(baseUrlsOf('astron')).toEqual(
      expect.arrayContaining([
        'https://maas-api.cn-huabei-1.xf-yun.com/anthropic',
        'https://maas-api.cn-huabei-1.xf-yun.com/v2',
        'https://maas-api.cn-huabei-1.xf-yun.com/v1',
      ]),
    );
    expect(baseUrlsOf('bailing')).toEqual(
      expect.arrayContaining([
        'https://api.ant-ling.com/anthropic',
        'https://api.ant-ling.com/v1',
      ]),
    );
    expect(baseUrlsOf('moark')).toEqual(
      expect.arrayContaining([
        'https://moark.com/anthropic',
        'https://api.moark.com/v1',
        'https://moark.com/v1',
      ]),
    );
    expect(baseUrlsOf('byteplus')).toEqual(
      expect.arrayContaining([
        'https://ark.ap-southeast.bytepluses.com/api/v3',
        'https://ark.eu-west.bytepluses.com/api/v3',
      ]),
    );
  });

  it('LongCat、小米 MiMo 与模力方舟的 Anthropic 端点显式使用 bearer 鉴权', () => {
    for (const [id, baseUrl] of [
      ['mimo', 'https://api.xiaomimimo.com/anthropic'],
      ['longcat', 'https://api.longcat.chat/anthropic'],
      ['moark', 'https://moark.com/anthropic'],
    ] as const) {
      const endpoint = endpointsOf(id).find((item) => item.baseUrl === baseUrl);
      expect(endpoint, id).toMatchObject({
        protocol: 'anthropic_messages',
        authStyle: 'bearer',
      });
    }
  });
});

describe('[provider-catalogs/preset-batch-one-models] 新增预设模型能力与绑定', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const newPresetIds = [
    'mimo',
    'mimo-token-plan',
    'hunyuan',
    'longcat',
    'streamlake',
    'streamlake-coding-plan',
    'astron',
    'astron-coding-plan',
    'astron-token-plan',
    'bailing',
    'moark',
    'qwencloud',
    'qwencloud-coding',
    'qwencloud-token-plan',
    'byteplus',
    'byteplus-coding-plan',
  ];

  it('模型能力、默认模型与协议绑定保持有效', () => {
    for (const id of newPresetIds) {
      const item = findPreset(presets, id);
      expect(item, id).not.toBeNull();
      if (item === null) continue;
      const protocols = new Set(
        item.regions.flatMap((region) => region.endpoints.map((endpoint) => endpoint.protocol)),
      );
      expect(item.models.length, id).toBeGreaterThan(0);
      for (const model of item.models) {
        expect(model.capabilities.contextWindow, `${id}/${model.modelId}`).toBeGreaterThan(0);
        expect(model.capabilities.effortLevels.length, `${id}/${model.modelId}`).toBeGreaterThan(0);
        expect(model.bindings.length, `${id}/${model.modelId}`).toBeGreaterThan(0);
        for (const binding of model.bindings) {
          expect(protocols.has(binding.protocol), `${id}/${model.modelId}/${binding.protocol}`).toBe(
            true,
          );
        }
      }
      const defaultModel = item.models.find((model) => model.modelId === item.defaultModelId);
      expect(defaultModel, id).toBeDefined();
      expect(defaultModel?.capabilities.effortLevels, id).toContain(item.defaultEffort ?? 'medium');
    }
  });
});

describe('[provider-catalogs/preset-batch-one-variants] 新增套餐族与端点隔离', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const familyIds = (familyId: string) =>
    presets.filter((item) => item.familyId === familyId).map((item) => item.presetId);
  const baseUrlsOf = (id: string) =>
    findPreset(presets, id)?.regions.flatMap((region) =>
      region.endpoints.map((endpoint) => endpoint.baseUrl),
    ) ?? [];

  it('同族预设共享 familyId 且 variantLabel 不同', () => {
    expect(familyIds('mimo')).toEqual(['mimo', 'mimo-token-plan']);
    expect(familyIds('streamlake')).toEqual(['streamlake', 'streamlake-coding-plan']);
    expect(familyIds('astron')).toEqual([
      'astron',
      'astron-coding-plan',
      'astron-token-plan',
    ]);
    expect(familyIds('qwencloud')).toEqual([
      'qwencloud',
      'qwencloud-coding',
      'qwencloud-token-plan',
    ]);
    expect(familyIds('byteplus')).toEqual(['byteplus', 'byteplus-coding-plan']);
    expect(familyIds('tencent')).toContain('hunyuan');
    for (const familyId of ['mimo', 'streamlake', 'astron', 'qwencloud', 'byteplus']) {
      const members = presets.filter((item) => item.familyId === familyId);
      const labels = members.map((item) => item.variantLabel);
      expect(new Set(labels).size, familyId).toBe(members.length);
    }
  });

  it('套餐预设只包含对应套餐的端点', () => {
    expect(baseUrlsOf('mimo-token-plan').every((url) => url.includes('token-plan-'))).toBe(true);
    expect(baseUrlsOf('streamlake').some((url) => url.includes('/coding/'))).toBe(false);
    expect(
      baseUrlsOf('streamlake-coding-plan').every((url) => url.includes('/coding/')),
    ).toBe(true);
    expect(baseUrlsOf('astron').every((url) => url.includes('maas-api.'))).toBe(true);
    expect(
      baseUrlsOf('astron-coding-plan').every((url) => url.includes('maas-coding-api.')),
    ).toBe(true);
    expect(
      baseUrlsOf('astron-token-plan').every((url) => url.includes('maas-token-api.')),
    ).toBe(true);
    expect(baseUrlsOf('qwencloud-token-plan').every((url) => url.includes('token-plan.'))).toBe(
      true,
    );
    expect(baseUrlsOf('qwencloud-coding').every((url) => url.includes('coding-intl.'))).toBe(true);
    expect(baseUrlsOf('byteplus').some((url) => url.includes('/coding'))).toBe(false);
    expect(
      baseUrlsOf('byteplus-coding-plan').every((url) => url.includes('/api/coding')),
    ).toBe(true);
  });
});

describe('[provider-catalogs/preset-batch-one-regions] QwenCloud 与 BytePlus 地区端点', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const regionsOf = (id: string) => findPreset(presets, id)?.regions ?? [];

  it('QwenCloud 按量按地区提供区域域名端点', () => {
    const regions = regionsOf('qwencloud');
    expect(regions.map((region) => region.regionId)).toEqual([
      'ap-southeast-1',
      'eu-central-1',
      'ap-northeast-1',
      'us-east-1',
    ]);
    for (const region of regions) {
      for (const endpoint of region.endpoints) {
        expect(endpoint.baseUrl.startsWith(`https://${region.regionId}.maas.qwencloudapi.com/`)).toBe(
          true,
        );
      }
    }
    const singapore = regions[0];
    expect(singapore?.endpoints.map((endpoint) => endpoint.protocol)).toEqual([
      'anthropic_messages',
      'openai_chat',
      'openai_responses',
    ]);
    expect(singapore?.endpoints[1]?.baseUrl).toBe(
      'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1',
    );
  });

  it('QwenCloud Token Plan 与 BytePlus 地区端点正确', () => {
    const tokenRegions = regionsOf('qwencloud-token-plan');
    expect(tokenRegions.map((region) => region.regionId)).toEqual(['global']);
    for (const endpoint of tokenRegions[0]?.endpoints ?? []) {
      expect(endpoint.baseUrl.startsWith('https://token-plan.maas.qwencloudapi.com/')).toBe(true);
    }

    const byteplus = regionsOf('byteplus');
    expect(byteplus.map((region) => region.regionId)).toEqual(['ap-southeast-1', 'eu-west-1']);
    expect(byteplus[0]?.endpoints.map((endpoint) => endpoint.baseUrl)).toEqual([
      'https://ark.ap-southeast.bytepluses.com/api/v3',
      'https://ark.ap-southeast.bytepluses.com/api/v3',
    ]);
    expect(byteplus[1]?.endpoints.map((endpoint) => endpoint.baseUrl)).toEqual([
      'https://ark.eu-west.bytepluses.com/api/v3',
      'https://ark.eu-west.bytepluses.com/api/v3',
    ]);

    expect(regionsOf('mimo-token-plan').map((region) => region.regionId)).toEqual([
      'cn',
      'sgp',
      'ams',
    ]);
  });
});

describe('[provider-catalogs/preset-batch-two-endpoints] 第二批扩展厂商与本地运行时预设', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const endpointsOf = (id: string) =>
    findPreset(presets, id)?.regions.flatMap((region) => region.endpoints) ?? [];
  const baseUrlsOf = (id: string) => endpointsOf(id).map((endpoint) => endpoint.baseUrl);
  const batchTwoIds = [
    'ollama-cloud',
    'ollama',
    'lm-studio',
    'vllm',
    'llama-cpp',
    'azure-openai',
    'nvidia',
    'sambanova',
    'digitalocean',
    'baseten',
    'vercel-ai-gateway',
    'vercel-token-pass',
    'cloudflare-ai-gateway',
    'meta-model-api',
    'microsoft-foundry',
  ];

  it('覆盖第二批厂商与本地运行时并声明端点与默认模型', () => {
    for (const id of batchTwoIds) {
      const item = findPreset(presets, id);
      expect(item, id).not.toBeNull();
      expect(item?.defaultModelId, id).toBeTruthy();
      expect(item?.models.some((model) => model.modelId === item.defaultModelId), id).toBe(true);
      expect(endpointsOf(id).length, id).toBeGreaterThan(0);
    }

    expect(baseUrlsOf('ollama-cloud')).toEqual(
      expect.arrayContaining(['https://ollama.com', 'https://ollama.com/v1']),
    );
    expect(baseUrlsOf('azure-openai')).toEqual([
      'https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1',
      'https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1',
    ]);
    expect(baseUrlsOf('nvidia')).toEqual([
      'https://integrate.api.nvidia.com/v1',
      'https://integrate.api.nvidia.com/v1',
    ]);
    expect(baseUrlsOf('sambanova')).toEqual(
      expect.arrayContaining(['https://api.sambanova.ai', 'https://api.sambanova.ai/v1']),
    );
    expect(baseUrlsOf('digitalocean')).toEqual(
      expect.arrayContaining(['https://inference.do-ai.run', 'https://inference.do-ai.run/v1']),
    );
    expect(baseUrlsOf('baseten')).toEqual(
      expect.arrayContaining(['https://inference.baseten.co', 'https://inference.baseten.co/v1']),
    );
    expect(baseUrlsOf('vercel-ai-gateway')).toEqual(
      expect.arrayContaining([
        'https://ai-gateway.vercel.sh/claude-code',
        'https://ai-gateway.vercel.sh/v1',
        'https://ai-gateway.vercel.sh/codex/v1',
      ]),
    );
    expect(baseUrlsOf('cloudflare-ai-gateway')).toEqual([
      'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai',
      'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
      'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
    ]);
    expect(baseUrlsOf('meta-model-api')).toEqual(
      expect.arrayContaining(['https://api.meta.ai', 'https://api.meta.ai/v1']),
    );
    expect(baseUrlsOf('microsoft-foundry')).toEqual([
      'https://YOUR_RESOURCE_NAME.services.ai.azure.com/anthropic',
    ]);
  });

  it('声明可配置鉴权与字面占位符', () => {
    expect(endpointsOf('azure-openai')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          protocol: 'openai_responses',
          authStyle: 'header',
          authHeader: 'api-key',
        }),
        expect.objectContaining({
          protocol: 'openai_chat',
          authStyle: 'header',
          authHeader: 'api-key',
        }),
      ]),
    );
    for (const id of [
      'ollama-cloud',
      'digitalocean',
      'baseten',
      'vercel-ai-gateway',
      'vercel-token-pass',
      'cloudflare-ai-gateway',
      'meta-model-api',
    ]) {
      const endpoint = endpointsOf(id).find((item) => item.protocol === 'anthropic_messages');
      expect(endpoint, id).toMatchObject({ authStyle: 'bearer' });
    }
    expect(baseUrlsOf('cloudflare-ai-gateway').every((url) => url.includes('YOUR_ACCOUNT_ID'))).toBe(
      true,
    );
    expect(baseUrlsOf('azure-openai').every((url) => url.includes('YOUR_RESOURCE_NAME'))).toBe(true);
    expect(
      baseUrlsOf('microsoft-foundry').every((url) => url.includes('YOUR_RESOURCE_NAME')),
    ).toBe(true);
  });
});

describe('[provider-catalogs/preset-batch-two-local] 本地运行时无鉴权与回环许可', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const localEndpoints = {
    ollama: ['http://localhost:11434', 'http://localhost:11434/v1'],
    'lm-studio': ['http://localhost:1234', 'http://localhost:1234/v1'],
    vllm: ['http://localhost:8000', 'http://localhost:8000/v1'],
    'llama-cpp': ['http://127.0.0.1:9931', 'http://127.0.0.1:9931/v1'],
  };

  it('本地运行时类别为 local 且端点无需鉴权并许可回环', () => {
    for (const [id, expectedUrls] of Object.entries(localEndpoints)) {
      const item = findPreset(presets, id);
      expect(item, id).not.toBeNull();
      expect(item?.category, id).toBe('local');
      const endpoints = item?.regions.flatMap((region) => region.endpoints) ?? [];
      expect(endpoints.length, id).toBe(3);
      for (const endpoint of endpoints) {
        expect(endpoint.authStyle, `${id}/${endpoint.protocol}`).toBe('none');
        expect(endpoint.allowLoopback, `${id}/${endpoint.protocol}`).toBe(true);
        expect(endpoint.baseUrl, `${id}/${endpoint.protocol}`).toMatch(
          /^http:\/\/(localhost|127\.0\.0\.1):\d+/,
        );
      }
      const urls = endpoints.map((endpoint) => endpoint.baseUrl);
      for (const url of expectedUrls) {
        expect(urls, id).toContain(url);
      }
      expect(
        endpoints.find((endpoint) => endpoint.protocol === 'anthropic_messages')?.baseUrl,
        id,
      ).toBe(expectedUrls[0]);
      const openaiEndpoints = endpoints.filter(
        (endpoint) => endpoint.protocol !== 'anthropic_messages',
      );
      expect(openaiEndpoints.every((endpoint) => endpoint.baseUrl === expectedUrls[1]), id).toBe(
        true,
      );
    }
  });
});

describe('[provider-catalogs/preset-batch-two-models] 第二批预设模型能力与绑定', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const batchTwoIds = [
    'ollama-cloud',
    'ollama',
    'lm-studio',
    'vllm',
    'llama-cpp',
    'azure-openai',
    'nvidia',
    'sambanova',
    'digitalocean',
    'baseten',
    'vercel-ai-gateway',
    'vercel-token-pass',
    'cloudflare-ai-gateway',
    'meta-model-api',
    'microsoft-foundry',
  ];
  const protocolsOf = (id: string) =>
    [
      ...new Set(
        (findPreset(presets, id)?.regions ?? []).flatMap((region) =>
          region.endpoints.map((endpoint) => endpoint.protocol),
        ),
      ),
    ].sort();

  it('模型能力、默认模型与协议绑定保持有效', () => {
    for (const id of batchTwoIds) {
      const item = findPreset(presets, id);
      expect(item, id).not.toBeNull();
      if (item === null) continue;
      const protocols = new Set(protocolsOf(id));
      expect(item.models.length, id).toBeGreaterThan(0);
      for (const model of item.models) {
        expect(model.capabilities.contextWindow, `${id}/${model.modelId}`).toBeGreaterThan(0);
        expect(model.capabilities.effortLevels.length, `${id}/${model.modelId}`).toBeGreaterThan(0);
        expect(model.bindings.length, `${id}/${model.modelId}`).toBeGreaterThan(0);
        for (const binding of model.bindings) {
          expect(protocols.has(binding.protocol), `${id}/${model.modelId}/${binding.protocol}`).toBe(
            true,
          );
        }
      }
      const defaultModel = item.models.find((model) => model.modelId === item.defaultModelId);
      expect(defaultModel, id).toBeDefined();
      expect(defaultModel?.capabilities.effortLevels, id).toContain(item.defaultEffort ?? 'medium');
    }
  });

  it('协议端点与模型绑定符合各厂商能力', () => {
    expect(protocolsOf('azure-openai')).toEqual(['openai_chat', 'openai_responses']);
    expect(protocolsOf('nvidia')).toEqual(['openai_chat', 'openai_responses']);
    expect(protocolsOf('baseten')).toEqual(['anthropic_messages', 'openai_chat']);
    expect(protocolsOf('microsoft-foundry')).toEqual(['anthropic_messages']);
    expect(protocolsOf('vercel-ai-gateway')).toEqual([
      'anthropic_messages',
      'openai_chat',
      'openai_responses',
    ]);

    const digitalOcean = findPreset(presets, 'digitalocean');
    const sonnet = digitalOcean?.models.find((model) => model.modelId === 'claude-sonnet-5-5');
    expect(sonnet?.bindings).toEqual(
      expect.arrayContaining([
        { protocol: 'anthropic_messages', upstreamModelId: 'claude-sonnet-5-5' },
        { protocol: 'openai_chat', upstreamModelId: 'anthropic-claude-sonnet-5.5' },
      ]),
    );
    const baseten = findPreset(presets, 'baseten');
    expect(
      baseten?.models.every((model) =>
        model.bindings.every((binding) => binding.protocol !== 'openai_responses'),
      ),
    ).toBe(true);
  });
});

describe('[provider-catalogs/preset-batch-two-variants] Vercel 变体与 Microsoft 端点隔离', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const family = presets.filter((item) => item.familyId === 'vercel');
  const baseUrlsOf = (id: string) =>
    findPreset(presets, id)?.regions.flatMap((region) =>
      region.endpoints.map((endpoint) => endpoint.baseUrl),
    ) ?? [];

  it('Vercel 变体共享 familyId 且 Token Pass 只含套餐模型', () => {
    expect(family.map((item) => item.presetId)).toEqual([
      'vercel-ai-gateway',
      'vercel-token-pass',
    ]);
    expect(new Set(family.map((item) => item.familyName))).toEqual(new Set(['Vercel AI Gateway']));
    expect(family.map((item) => item.variantLabel)).toEqual(['按量', 'Token Pass']);

    const tokenPass = findPreset(presets, 'vercel-token-pass');
    expect(tokenPass?.models.map((model) => model.modelId)).toEqual([
      'zai/glm-5.3',
      'zai/glm-5.3-flash',
      'moonshotai/kimi-k3.1-pro',
      'deepseek/deepseek-v4.1-flash',
    ]);
    expect(baseUrlsOf('vercel-token-pass')).toEqual(baseUrlsOf('vercel-ai-gateway'));
  });

  it('Azure OpenAI 与 Microsoft Foundry 使用独立端点', () => {
    expect(baseUrlsOf('azure-openai').every((url) => url.includes('.openai.azure.com/openai/v1'))).toBe(
      true,
    );
    expect(baseUrlsOf('microsoft-foundry').every((url) => url.includes('.services.ai.azure.com/anthropic'))).toBe(
      true,
    );
    const azureProtocols = new Set(
      (findPreset(presets, 'azure-openai')?.regions ?? []).flatMap((region) =>
        region.endpoints.map((endpoint) => endpoint.protocol),
      ),
    );
    expect(azureProtocols.has('anthropic_messages')).toBe(false);
    const foundryProtocols = new Set(
      (findPreset(presets, 'microsoft-foundry')?.regions ?? []).flatMap((region) =>
        region.endpoints.map((endpoint) => endpoint.protocol),
      ),
    );
    expect(foundryProtocols.has('openai_chat')).toBe(false);
  });
});

describe('[provider-catalogs/preset-batch-three-endpoints] 第三批扩展厂商与 OAuth/Bedrock 预设', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const endpointsOf = (id: string) =>
    findPreset(presets, id)?.regions.flatMap((region) => region.endpoints) ?? [];

  it('覆盖 GitHub Copilot、xAI OAuth 与 AWS Bedrock 端点及鉴权', () => {
    for (const id of ['github-copilot', 'xai-oauth', 'aws-bedrock']) {
      const item = findPreset(presets, id);
      expect(item, id).not.toBeNull();
      expect(item?.defaultModelId, id).toBeTruthy();
      expect(item?.models.some((model) => model.modelId === item.defaultModelId), id).toBe(true);
    }

    const copilot = findPreset(presets, 'github-copilot');
    expect(copilot?.category).toBe('third_party');
    expect(endpointsOf('github-copilot')).toEqual([
      expect.objectContaining({
        protocol: 'openai_chat',
        baseUrl: 'https://api.githubcopilot.com',
        authStyle: 'bearer',
        headers: expect.objectContaining({
          'Editor-Version': expect.any(String),
          'Editor-Plugin-Version': expect.any(String),
          'Copilot-Integration-Id': expect.any(String),
          'User-Agent': expect.any(String),
        }),
      }),
    ]);

    const xai = findPreset(presets, 'xai-oauth');
    expect(xai?.category).toBe('official');
    expect(endpointsOf('xai-oauth')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          protocol: 'openai_chat',
          baseUrl: 'https://api.x.ai/v1',
          authStyle: 'bearer',
        }),
        expect.objectContaining({
          protocol: 'openai_responses',
          baseUrl: 'https://api.x.ai/v1',
          authStyle: 'bearer',
        }),
      ]),
    );

    const bedrock = findPreset(presets, 'aws-bedrock');
    expect(bedrock?.category).toBe('cloud_provider');
    expect(bedrock?.regions.length).toBeGreaterThanOrEqual(4);
    for (const region of bedrock?.regions ?? []) {
      const endpoints = region.endpoints;
      expect(
        endpoints.find((endpoint) => endpoint.protocol === 'anthropic_messages'),
        region.regionId,
      ).toMatchObject({
        baseUrl: `https://bedrock-runtime.${region.regionId}.amazonaws.com/anthropic`,
        authStyle: 'x-api-key',
        headers: expect.objectContaining({ 'anthropic-version': '2023-06-01' }),
      });
      expect(
        endpoints.find((endpoint) => endpoint.protocol === 'openai_chat'),
        region.regionId,
      ).toMatchObject({
        baseUrl: `https://bedrock-runtime.${region.regionId}.amazonaws.com/openai/v1`,
        authStyle: 'bearer',
      });
    }
  });
});

describe('[provider-catalogs/preset-batch-three-models] 第三批预设模型能力与绑定', () => {
  const presets = BUNDLED_PRESET_CATALOG.presets;
  const protocolsOf = (id: string) =>
    [
      ...new Set(
        (findPreset(presets, id)?.regions ?? []).flatMap((region) =>
          region.endpoints.map((endpoint) => endpoint.protocol),
        ),
      ),
    ].sort();

  it('模型能力、默认模型与协议绑定保持有效', () => {
    for (const id of ['github-copilot', 'xai-oauth', 'aws-bedrock']) {
      const item = findPreset(presets, id);
      expect(item, id).not.toBeNull();
      if (item === null) continue;
      const protocols = new Set(protocolsOf(id));
      expect(item.models.length, id).toBeGreaterThan(0);
      for (const model of item.models) {
        expect(model.capabilities.contextWindow, `${id}/${model.modelId}`).toBeGreaterThan(0);
        expect(model.capabilities.effortLevels.length, `${id}/${model.modelId}`).toBeGreaterThan(0);
        expect(model.bindings.length, `${id}/${model.modelId}`).toBeGreaterThan(0);
        for (const binding of model.bindings) {
          expect(protocols.has(binding.protocol), `${id}/${model.modelId}/${binding.protocol}`).toBe(
            true,
          );
        }
      }
      const defaultModel = item.models.find((model) => model.modelId === item.defaultModelId);
      expect(defaultModel, id).toBeDefined();
      expect(defaultModel?.capabilities.effortLevels, id).toContain(item.defaultEffort ?? 'medium');
    }
  });

  it('各预设模型绑定只使用自身可用协议', () => {
    const copilot = findPreset(presets, 'github-copilot');
    expect(copilot?.models.every((model) => model.bindings.every((binding) => binding.protocol === 'openai_chat'))).toBe(true);
    const xai = findPreset(presets, 'xai-oauth');
    expect(
      xai?.models.every(
        (model) =>
          model.bindings.some((binding) => binding.protocol === 'openai_chat') &&
          model.bindings.some((binding) => binding.protocol === 'openai_responses'),
      ),
    ).toBe(true);
    const bedrock = findPreset(presets, 'aws-bedrock');
    for (const model of bedrock?.models ?? []) {
      if (model.modelId.startsWith('global.anthropic.')) {
        expect(model.bindings.map((binding) => binding.protocol)).toEqual(['anthropic_messages']);
      } else {
        expect(model.bindings.map((binding) => binding.protocol)).toEqual(['openai_chat']);
      }
    }
  });
});

describe('[provider-catalogs/preset-batch-three-oauth] 第三批 OAuth 预设映射', () => {
  it('仅 GitHub Copilot 与 xAI OAuth 映射到设备码登录', () => {
    expect(oauthProviderForPreset('github-copilot')).toMatchObject({
      provider: 'github-copilot',
      deviceAuthorizationUrl: 'https://github.com/login/device/code',
      tokenUrl: 'https://github.com/login/oauth/access_token',
    });
    expect(oauthProviderForPreset('xai-oauth')).toMatchObject({
      provider: 'xai-oauth',
      deviceAuthorizationUrl: 'https://auth.x.ai/oauth2/device/code',
      tokenUrl: 'https://auth.x.ai/oauth2/token',
    });
    expect(oauthProviderForPreset('aws-bedrock')).toBeNull();
    expect(oauthProviderForPreset('xai')).toBeNull();
  });
});
