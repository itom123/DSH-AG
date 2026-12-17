import type { ManagedStatus, ManagedQuota, SessionBinding } from './main/managed/index.ts'
import type { Action, Entry } from './ui/managed/view.ts'
import type { Model } from './shared.ts'

export type DeviceAction = Action | 'refresh' | 'catalog' | 'choose' | 'workspace' | 'device'
export type DeviceCommand = DeviceAction | Entry
/** Display data only. No keys, origin, subject identifiers or server revision. */
export type EmployeeModel = Pick<Model, 'id' | 'label' | 'vendor' | 'vendorId' | 'priceText' | 'route'>
export type EmployeePresentation = {
  groupName: string
  models: EmployeeModel[]
  images: EmployeeModel[]
}
export type EmployeeView = {
  revision: number
  // An operation belongs to one device/attempt and one gate generation.
  generation: number
  inputEpoch: number
  status: ManagedStatus
  now: number
  busy: DeviceCommand | null
  canReplace?: boolean
  allowance?: import('./main/managed/allowance.ts').Allowance
  quota: { current: SessionBinding; value: ManagedQuota; fetchedAt: number } | null
  models: string[]
  catalog?: Pick<EmployeePresentation, 'groupName' | 'models'>
  folder: boolean
  selected?: string
  routeActive?: boolean
  workspace: boolean
  problem: 'unavailable' | 'catalogue' | 'workspace' | 'history' | null
}
export type ManagedBridge = {
  read(): Promise<EmployeeView>
  watch(fn: (view: EmployeeView) => void): () => void
  action(generation: number, op: DeviceAction, model?: string): Promise<EmployeeView>
  secret(generation: number, op: Entry, value: string): Promise<EmployeeView>
}
const inputs = ['startPairing', 'signIn', 'setInitialPin', 'setResetPin']
const actions = [
  'lock',
  'signOut',
  'disconnect',
  'cancelPairing',
  'cancelSignIn',
  'requestPinReset',
  'cancelPinReset',
  'flushRetirement',
  'refreshQuota',
  'catalog',
  'refresh',
  'choose',
  'workspace',
  'device'
]
const validGeneration = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

// Used independently on both sides of the isolated preload. No catch-all
// argument object, arbitrary channel, origin, URL or renderer-supplied path.
export function acceptsInput(generation: unknown, name: unknown, value: unknown): name is Entry {
  return (
    validGeneration(generation) &&
    typeof name === 'string' &&
    inputs.includes(name) &&
    typeof value === 'string' &&
    (name === 'startPairing' ? /^hgi1\.[a-zA-Z0-9_-]{43}$/.test(value) : /^[0-9]{8}$/.test(value))
  )
}
export function acceptsAction(generation: unknown, name: unknown, model: unknown): name is DeviceAction {
  return (
    validGeneration(generation) &&
    typeof name === 'string' &&
    actions.includes(name) &&
    (name === 'workspace'
      ? typeof model === 'string' && model.length > 0 && model.length <= 255
      : model === undefined)
  )
}
