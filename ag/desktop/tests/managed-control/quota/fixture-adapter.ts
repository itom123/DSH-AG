// TEST ADAPTER ONLY. Loads the frozen fixture read-only (hash-checked), swaps
// its deliberate stand-in employee_id for a fixed synthetic UUID, and derives
// privacy-sentinel needles at runtime so no sentinel value is written to disk.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  isRecord,
  makeBinding,
  type BindingContext,
  type ManagedBinding
} from '../../../src/main/managed/quota/contract.ts'
import { readStrictJson } from '../../../src/main/managed/quota/strict-json.ts'

export const FROZEN_FIXTURE_SHA256 = 'AF8BABF23B11E42CD4659A015DAC6B6DBAB332AD2BCA00CF0CFBB4C25FF73357'
export const fixturePath =
  process.env.HARNESS_MANAGED_FIXTURE ||
  new URL('../fixtures/HARNESS-MANAGED-V1.fixture.json', import.meta.url)
/** Fixed synthetic identities (valid lowercase UUIDs, obviously not real). */
export const SYNTHETIC_EMPLOYEE_ID = '00000000-0000-4000-8000-00000000e001'
export const SYNTHETIC_OTHER_EMPLOYEE_ID = '00000000-0000-4000-8000-00000000e002'

export type Json = Record<string, unknown>
let cached: Json | undefined

export function frozenFixture(): Json {
  if (cached) return cached
  const bytes = readFileSync(fixturePath)
  const digest = createHash('sha256').update(bytes).digest('hex').toUpperCase()
  if (digest !== FROZEN_FIXTURE_SHA256) throw new Error('fixture does not match the frozen SHA-256')
  const read = readStrictJson(bytes.toString('utf8'), 1 << 20, 32)
  if (!read.ok || !isRecord(read.value)) throw new Error('fixture is not strict JSON')
  cached = read.value
  return cached
}

export function section(name: string): Json {
  const value = frozenFixture()[name]
  if (!isRecord(value)) throw new Error('fixture section missing: ' + name)
  return structuredClone(value)
}

export function strings(name: string): string[] {
  const value = frozenFixture()[name]
  if (!Array.isArray(value) || !value.every(v => typeof v === 'string'))
    throw new Error('fixture list missing: ' + name)
  return [...(value as string[])]
}

export const standInEmployee = (): unknown => section('hierarchy').employee
export const fixtureGroupId = (): number => section('model_example').group_id as number
export function fixtureDeviceId(): string {
  const vectors = frozenFixture().proof_vectors
  const first: unknown = Array.isArray(vectors) ? vectors[0] : undefined
  if (!isRecord(first) || typeof first.device_id !== 'string') throw new Error('fixture proof vector missing')
  return first.device_id
}

export type QuotaExample = 'quota_limited' | 'quota_window_only' | 'quota_unlimited'

/** The fixture example with its stand-in employee_id replaced (test adapter only). */
export function adaptedQuota(name: QuotaExample, employeeId = SYNTHETIC_EMPLOYEE_ID): Json {
  const quota = section(name)
  if (quota.employee_id !== standInEmployee()) throw new Error('fixture stand-in employee id changed')
  quota.employee_id = employeeId
  return quota
}

export function binding(
  overrides: Partial<Record<'employeeId' | 'groupId' | 'deviceId' | 'epoch', unknown>> = {}
) {
  const made = makeBinding({
    employeeId: SYNTHETIC_EMPLOYEE_ID,
    groupId: fixtureGroupId(),
    deviceId: fixtureDeviceId(),
    epoch: 1,
    ...overrides
  })
  if (!made) throw new Error('synthetic binding invalid')
  return made
}

export const context = (
  b: ManagedBinding = binding(),
  current: ManagedBinding | null = b
): BindingContext => ({
  requestedFor: b,
  current
})

// ---------------------------------------------------------------------------
// Privacy sentinels (fixture synthetic_private_source_only), derived at runtime.

export type Needle = Readonly<{ id: string; needle: string }>

function numberForms(n: string): string[] {
  const [whole = '', frac] = n.split('.')
  const group = (sep: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, sep)
  const tail = (sep: string) => (frac ? sep + frac : '')
  const forms = new Set([
    n,
    group(',') + tail('.'),
    group('.') + tail(','),
    group(' ') + tail(','),
    group('\u202f') + tail(','),
    group("'") + tail('.'),
    whole + tail(',')
  ])
  if (frac) forms.add(whole + frac) // integer cents
  return [...forms]
}

/**
 * Every sentinel value, its family prefix, its numeric part in common locale
 * forms, and base64/base64url copies. `generic` adds the shared prefix of all
 * sentinels (for in-memory output scans; source files legitimately name the
 * fixture section that holds them).
 */
export function sentinelNeedles(generic = true): Needle[] {
  const source = section('synthetic_private_source_only')
  const values = Object.values(source).filter((v): v is string => typeof v === 'string')
  const needles: Needle[] = []
  if (generic && values.length) {
    let prefix = values[0] ?? ''
    for (const v of values) while (!v.startsWith(prefix)) prefix = prefix.slice(0, -1)
    if (prefix.length >= 4) needles.push({ id: 'sentinel_prefix', needle: prefix })
  }
  for (const [id, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue
    needles.push({ id, needle: value })
    const family = value.replace(/[0-9.,]+$/, '')
    if (family !== value && family.length >= 8) needles.push({ id: id + ':family', needle: family })
    const number = /([0-9]+(?:\.[0-9]+)?)$/.exec(value)?.[1]
    if (number) for (const form of numberForms(number)) needles.push({ id: id + ':number', needle: form })
    needles.push({ id: id + ':base64', needle: Buffer.from(value).toString('base64') })
    needles.push({ id: id + ':base64url', needle: Buffer.from(value).toString('base64url') })
  }
  return needles
}

/** Sentinel ids found in text (case-insensitive). Never returns matched content. */
export function sentinelHits(text: string, needles: readonly Needle[] = sentinelNeedles()): string[] {
  const hay = text.toLowerCase()
  return [...new Set(needles.filter(n => hay.includes(n.needle.toLowerCase())).map(n => n.id))]
}

/** Words that would reveal owner finances or misdirect an employee. */
export const FORBIDDEN_UI_WORDS = [
  'balance',
  'subscription',
  'funding',
  'recharge',
  'top up',
  'top-up',
  'billing',
  'payment',
  'account',
  'owner',
  'wallet',
  '余额',
  '订阅',
  '充值',
  '账户',
  '账号',
  '资金',
  '支付',
  '钱包',
  '老板'
] as const

export const uiWordHits = (text: string): string[] =>
  FORBIDDEN_UI_WORDS.filter(word => text.toLowerCase().includes(word.toLowerCase()))

/** Every number anywhere in a JSON-safe value. */
export function numbersIn(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number') out.push(value)
  else if (Array.isArray(value)) for (const v of value) numbersIn(v, out)
  else if (value && typeof value === 'object') for (const v of Object.values(value)) numbersIn(v, out)
  return out
}

/** Every object key anywhere in a JSON-safe value. */
export function keysIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) keysIn(v, out)
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.push(k)
      keysIn(v, out)
    }
  return out
}
