import {
  asArray,
  asNumber,
  asObject,
  asString,
  bearerHeaders,
  ensureOk,
  hostnameOf,
  malformed,
  numberString,
  originOf,
  parseJsonObject,
  rawAuthorizationHeaders,
  requireKey,
} from '../helpers.js';
import {
  availableReport,
  type UsageAdapter,
  type UsageAmount,
  type UsageHttp,
  type UsageQueryContext,
  type UsageReport,
} from '../types.js';

function amount(
  id: string,
  label: string,
  unit: string,
  total: string | undefined,
  extra: { granted?: string; toppedUp?: string; used?: string } = {},
): UsageAmount {
  return {
    id,
    label,
    unit,
    ...(total === undefined ? {} : { total }),
    ...(extra.granted === undefined ? {} : { granted: extra.granted }),
    ...(extra.toppedUp === undefined ? {} : { toppedUp: extra.toppedUp }),
    ...(extra.used === undefined ? {} : { used: extra.used }),
  };
}

async function queryDeepSeek(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/user/balance`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const infos = asArray(body.balance_infos)
    .map((item) => asObject(item))
    .filter((item): item is Record<string, unknown> => item !== null);
  if (infos.length === 0) malformed('deepseek balance_infos is empty');

  const amounts = infos.map((info) => {
    const currency = asString(info.currency) ?? 'CNY';
    const granted = numberString(info.granted_balance);
    const toppedUp = numberString(info.topped_up_balance);
    return amount(
      currency.toLowerCase(),
      currency,
      currency,
      numberString(info.total_balance),
      {
        ...(granted === undefined ? {} : { granted }),
        ...(toppedUp === undefined ? {} : { toppedUp }),
      },
    );
  });
  const anyPositive = amounts.some((item) => Number(item.total ?? '0') > 0);
  const visible = anyPositive
    ? amounts.filter((item) => Number(item.total ?? '0') > 0)
    : amounts;
  return availableReport({ amounts: visible.length === 0 ? amounts : visible, windows: [] });
}

async function queryStepFun(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: 'https://api.stepfun.com/v1/accounts',
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const balance = numberString(body.balance);
  if (balance === undefined) malformed('stepfun balance missing');
  return availableReport({
    amounts: [amount('balance', '余额', 'CNY', balance)],
    windows: [],
  });
}

async function querySiliconFlow(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/v1/user/info`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const data = asObject(body.data) ?? body;
  const total = numberString(data.totalBalance);
  if (total === undefined) malformed('siliconflow totalBalance missing');
  const unit = hostnameOf(ctx.baseUrl).endsWith('.cn') ? 'CNY' : 'USD';
  return availableReport({
    amounts: [amount('balance', '余额', unit, total)],
    windows: [],
  });
}

async function queryOpenRouter(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/api/v1/credits`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const data = asObject(body.data) ?? body;
  const total = asNumber(data.total_credits);
  const used = asNumber(data.total_usage);
  if (total === null || used === null) malformed('openrouter credits missing');
  const remaining = total - used;
  return availableReport({
    amounts: [
      amount('credits', '余额', 'USD', String(remaining), { used: String(used) }),
    ],
    windows: [],
  });
}

async function queryNovita(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/v3/user/balance`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const available = asNumber(body.availableBalance);
  if (available === null) malformed('novita availableBalance missing');
  return availableReport({
    amounts: [amount('balance', '余额', 'USD', String(available / 10000))],
    windows: [],
  });
}

async function queryMimoBalance(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/v1/platform/balance`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const infos = asArray(body.balance_infos)
    .map((item) => asObject(item))
    .filter((item): item is Record<string, unknown> => item !== null);
  const amounts = infos.flatMap((info) => {
    const totalAvailable = asNumber(info.total_available);
    if (totalAvailable === null) return [];
    const frozen = asNumber(info.frozen_balance) ?? 0;
    const currency = asString(info.currency) ?? 'CNY';
    return [
      amount(
        currency.toLowerCase(),
        currency,
        currency,
        String(totalAvailable - frozen),
      ),
    ];
  });
  if (amounts.length === 0) malformed('mimo balance_infos is empty');
  return availableReport({ amounts, windows: [] });
}

export async function queryZhipuBalance(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const host = hostnameOf(ctx.baseUrl);
  const zone = host === 'api.z.ai' || host.endsWith('.z.ai') ? 'z.ai' : 'bigmodel.cn';
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/api/biz/account/query-customer-account-report`,
    method: 'GET',
    headers: rawAuthorizationHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  if (body.success === false) malformed('zhipu balance request failed');
  const data = asObject(body.data) ?? body;
  const balance = asNumber(data.availableBalance) ?? asNumber(data.balance);
  if (balance === null) malformed('zhipu balance missing');
  const unit = zone === 'bigmodel.cn' ? 'CNY' : 'USD';
  return availableReport({
    amounts: [amount('balance', '余额', unit, String(balance))],
    windows: [],
  });
}

async function queryMoonshot(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/v1/users/me/balance`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const data = asObject(body.data) ?? body;
  const available = asNumber(data.available_balance);
  if (available === null) malformed('moonshot available_balance missing');
  const unit = hostnameOf(ctx.baseUrl).endsWith('.cn') ? 'CNY' : 'USD';
  return availableReport({
    amounts: [amount('balance', '余额', unit, String(available))],
    windows: [],
  });
}

export const balanceAdapters: readonly UsageAdapter[] = [
  {
    id: 'deepseek-balance',
    label: 'DeepSeek 余额',
    usesBaseUrl: true,
    query: queryDeepSeek,
  },
  {
    id: 'stepfun-balance',
    label: 'StepFun 余额',
    usesBaseUrl: false,
    query: queryStepFun,
  },
  {
    id: 'siliconflow-cn-balance',
    label: 'SiliconFlow 余额（国内）',
    usesBaseUrl: true,
    query: querySiliconFlow,
  },
  {
    id: 'siliconflow-global-balance',
    label: 'SiliconFlow 余额（国际）',
    usesBaseUrl: true,
    query: querySiliconFlow,
  },
  {
    id: 'openrouter-balance',
    label: 'OpenRouter 余额',
    usesBaseUrl: true,
    query: queryOpenRouter,
  },
  {
    id: 'novita-balance',
    label: 'Novita AI 余额',
    usesBaseUrl: true,
    query: queryNovita,
  },
  {
    id: 'mimo-balance',
    label: 'Xiaomi MiMo 余额',
    usesBaseUrl: true,
    query: queryMimoBalance,
  },
  {
    id: 'zhipu-balance',
    label: '智谱 GLM 余额',
    usesBaseUrl: true,
    query: queryZhipuBalance,
  },
  {
    id: 'moonshot-cn-balance',
    label: 'Moonshot 余额（国内）',
    usesBaseUrl: true,
    query: queryMoonshot,
  },
  {
    id: 'moonshot-global-balance',
    label: 'Moonshot 余额（国际）',
    usesBaseUrl: true,
    query: queryMoonshot,
  },
];
