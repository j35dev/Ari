import type { DiscoveredModel, EndpointFlavor } from '@ari/contracts/endpoint'
import { rpc } from '../../lib/rpc'
import { keyProblem } from './setup-problems'

export type KeyCompanyId = 'openrouter' | 'anthropic' | 'openai' | 'google'

export interface KeyCompany {
  id: KeyCompanyId | 'ollama'
  name: string
  baseUrl: string
  flavor: EndpointFlavor
  /** What a key of theirs starts with. */
  prefix: RegExp | null
  /** Where one is made. */
  keysUrl: string
  /** Models to start on, best first; the newest match is taken. */
  prefer: readonly RegExp[]
}

export const KEY_COMPANIES: readonly (KeyCompany & { id: KeyCompanyId })[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    flavor: 'anthropic-messages',
    prefix: /^sk-ant-/,
    keysUrl: 'https://platform.claude.com/settings/keys',
    prefer: [/^claude-sonnet-\d/, /^claude-/],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    flavor: 'openai-chat',
    prefix: /^sk-or-/,
    keysUrl: 'https://openrouter.ai/settings/keys',
    prefer: [/^anthropic\/claude-sonnet-[\d.]+$/, /^openai\/gpt-[\d.]+$/],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    flavor: 'openai-chat',
    // Last: every sk- key that is not one of the above.
    prefix: /^sk-/,
    keysUrl: 'https://platform.openai.com/api-keys',
    prefer: [/^gpt-[\d.]+$/, /^gpt-\d/],
  },
  {
    id: 'google',
    name: 'Google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    flavor: 'openai-chat',
    prefix: /^AIza/,
    keysUrl: 'https://aistudio.google.com/apikey',
    prefer: [/^(?:models\/)?gemini-[\d.]+-(?:flash|pro)$/, /^(?:models\/)?gemini-/],
  },
]

export const OLLAMA: KeyCompany = {
  id: 'ollama',
  name: 'Ollama',
  baseUrl: 'http://localhost:11434',
  flavor: 'ollama',
  prefix: null,
  keysUrl: 'https://ollama.com/download',
  prefer: [],
}

/** Whose key this is, from how it starts; null when it does not say. */
export function companyOfKey(key: string): (typeof KEY_COMPANIES)[number] | null {
  const value = key.trim()
  return KEY_COMPANIES.find((company) => company.prefix?.test(value)) ?? null
}

/** The model a first message runs on. */
export function firstModel(company: KeyCompany, models: readonly DiscoveredModel[]): string {
  for (const pattern of company.prefer) {
    const newest = models
      .filter((model) => pattern.test(model.id))
      .sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }))[0]
    if (newest) return newest.id
  }
  return models[0]!.id
}

/** Models Ollama serves on this computer; empty when it is not running. */
export async function localModels(): Promise<number> {
  try {
    const listing = await rpc.invoke('endpoints.discoverModels', {
      baseUrl: OLLAMA.baseUrl,
      flavor: OLLAMA.flavor,
      apiKey: null,
      persist: false,
    })
    return listing.error === null ? listing.models.length : 0
  } catch {
    return 0
  }
}

/**
 * Checks a key against the company's real model list and saves it only once
 * that answers. Resolves to what went wrong, or null when it is connected.
 */
export async function connectCompany(
  company: KeyCompany,
  apiKey: string | null,
): Promise<string | null> {
  const listing = await rpc.invoke('endpoints.discoverModels', {
    baseUrl: company.baseUrl,
    flavor: company.flavor,
    apiKey,
    persist: false,
  })
  if (listing.error !== null || listing.models.length === 0)
    return keyProblem(company.name, listing.error)
  await rpc.invoke('endpoints.upsert', {
    id: `ari-setup-${company.id}`,
    name: company.name,
    baseUrl: company.baseUrl,
    flavor: company.flavor,
    model: firstModel(company, listing.models),
    models: listing.models.map((model) => ({
      id: model.id,
      label: model.label,
      contextWindow: model.contextWindow,
      source: 'discovered' as const,
    })),
    apiKey,
    headers: {},
  })
  // A switched-off Ari Core would hide the endpoint it was just given.
  await rpc.invoke('settings.update', { ariCore: { enabled: true } })
  return null
}
