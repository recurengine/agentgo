import type { CustomUsageRecipe, UsageRecipeExpr } from './recipes/types.js';

export interface UsageTemplate {
  id: string;
  label: string;
  recipe: CustomUsageRecipe;
}

export interface UsageTemplateOption {
  id: string;
  label: string;
  recipeJson: string;
}

const path = (value: string): UsageRecipeExpr => ({ path: value });
const constant = (value: number): UsageRecipeExpr => ({ const: value });
const mul = (left: UsageRecipeExpr, right: UsageRecipeExpr): UsageRecipeExpr => ({
  mul: [left, right],
});
const div = (left: UsageRecipeExpr, right: UsageRecipeExpr): UsageRecipeExpr => ({
  div: [left, right],
});
const sub = (left: UsageRecipeExpr, right: UsageRecipeExpr): UsageRecipeExpr => ({
  sub: [left, right],
});

const genericBalance: CustomUsageRecipe = {
  schemaVersion: 1,
  label: '通用余额',
  request: { method: 'GET', path: '/v1/balance', auth: 'bearer' },
  extract: {
    amounts: [
      {
        id: { const: 'balance' },
        label: { const: '余额' },
        unit: { path: 'currency', fallback: 'USD' },
        total: {
          coalesce: [
            path('data.total_balance'),
            path('data.balance'),
            path('total_balance'),
            path('balance'),
            path('total'),
          ],
        },
        used: {
          coalesce: [path('data.used'), path('data.used_balance'), path('used'), path('used_balance')],
        },
      },
    ],
  },
};

const newApi: CustomUsageRecipe = {
  schemaVersion: 1,
  label: 'NewAPI 余额',
  request: { method: 'GET', path: '/api/usage/token/', auth: 'bearer' },
  checks: [{ when: { path: 'success', equals: false }, fail: 'unauthorized' }],
  extract: {
    amounts: [
      {
        select: { path: 'data', fallbackRoot: true },
        id: { const: 'balance' },
        label: { const: '余额' },
        unit: { const: 'USD' },
        total: div(path('quota'), constant(500000)),
        used: div(path('used_quota'), constant(500000)),
      },
    ],
  },
};

const sub2api: CustomUsageRecipe = {
  schemaVersion: 1,
  label: 'Sub2API 用量',
  request: { method: 'GET', path: '/v1/usage', auth: 'bearer' },
  checks: [{ when: { path: 'isValid', equals: false }, fail: 'forbidden' }],
  extract: {
    amounts: [
      {
        when: { path: 'balance', exists: true },
        id: { const: 'balance' },
        label: { const: '余额' },
        unit: { path: 'currency', fallback: 'USD' },
        total: path('balance'),
      },
    ],
    windows: [
      {
        id: 'quota',
        label: '额度',
        when: {
          all: [
            { path: 'remaining', exists: true },
            { path: 'limit', exists: true },
            { path: 'limit', gt: 0 },
          ],
        },
        usedPercent: mul(div(sub(path('limit'), path('remaining')), path('limit')), constant(100)),
        resetsAt: path('expires_at'),
      },
    ],
  },
};

const custom: CustomUsageRecipe = {
  schemaVersion: 1,
  label: '自定义用量规则',
  request: { method: 'GET', path: '/v1/balance', auth: 'bearer' },
  extract: {
    amounts: [
      {
        id: { const: 'balance' },
        label: { const: '余额' },
        unit: { const: 'CNY' },
        total: path('balance'),
      },
    ],
  },
};

export const usageTemplates: readonly UsageTemplate[] = [
  { id: 'generic-balance', label: '通用余额', recipe: genericBalance },
  { id: 'newapi', label: 'NewAPI 余额', recipe: newApi },
  { id: 'sub2api', label: 'Sub2API 用量', recipe: sub2api },
  { id: 'custom', label: '自定义声明式规则', recipe: custom },
];

export function usageTemplateById(id: string): UsageTemplate | null {
  return usageTemplates.find((template) => template.id === id) ?? null;
}

export function usageTemplateOptions(): UsageTemplateOption[] {
  return usageTemplates.map((template) => ({
    id: template.id,
    label: template.label,
    recipeJson: JSON.stringify(template.recipe),
  }));
}
