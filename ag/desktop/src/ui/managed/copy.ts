// Only locally authored text crosses this boundary. The renderer never interpolates diagnostic strings.
export type Locale = 'en' | 'zh'

const words = {
  device: ['Managed device', '受管设备'],
  starting: ['Checking access…', '正在检查访问权限…'],
  unavailable: ['Access unavailable', '暂时无法访问'],
  retryLater: ['Try again later or contact your administrator.', '请稍后重试或联系管理员。'],
  unpaired: ['Pair this device', '配对这台设备'],
  invitation: ['Company invitation', '公司邀请码'],
  inviteHint: [
    'Use the invitation for your employee profile. Each device needs separate approval.',
    '请使用分配给你的公司邀请码。每台设备都需要单独批准。'
  ],
  startPairing: ['Request Pairing', '申请配对'],
  badInvitation: ['Enter the full invitation from your company.', '请填写公司提供的完整邀请码。'],
  pairing: ['Waiting for approval', '等待配对批准'],
  reset_pending: ['Waiting for PIN reset approval', '等待批准重置 PIN'],
  compare: [
    'Ask your administrator to check this code in Harness before approving.',
    '请管理员在智能体工作台核对下方代码后再批准。'
  ],
  matching: ['Matching code', '核对码'],
  remaining: ['Time left', '剩余时间'],
  expired: ['Request expired', '申请已过期'],
  restart: ['Close this request and start a new one.', '请关闭本次申请后重新发起。'],
  checking: ['Checking request…', '正在检查申请…'],
  completing: ['Pairing approved. Finishing setup…', '配对已批准，正在完成设置…'],
  cancelPairing: ['Cancel Pairing', '取消配对'],
  cancelPinReset: ['Cancel Reset', '取消重置'],
  close: ['Close', '关闭'],
  paired: ['Device paired', '设备已配对'],
  pin_setup: ['Set your PIN', '设置 PIN'],
  setHint: [
    'Use the same PIN on all your approved devices. Sign in separately after saving it.',
    '所有已批准的设备共用一个 PIN。保存后，请用它登录。'
  ],
  signed_out: ['Employee sign-in', '员工登录'],
  locked: ['Device locked', '设备已锁定'],
  pin: ['8-digit PIN', '8 位数字 PIN'],
  newPin: ['New 8-digit PIN', '新 PIN（8 位数字）'],
  repeat: ['Confirm PIN', '再次输入 PIN'],
  badPin: ['Enter exactly 8 digits from 0 to 9.', '请输入 8 位数字（0–9）。'],
  mismatch: ['The PINs don’t match. Enter both again.', '两次输入的 PIN 不一致，请重新输入。'],
  pinLocked: ['PIN locked', 'PIN 已锁定'],
  resetHint: ['Request approval before choosing a new PIN.', '请先申请重置，获批后再设置新 PIN。'],
  requestPinReset: ['Request PIN Reset', '申请重置 PIN'],
  resetWarning: [
    'Approval signs you out on every device and disables the old PIN.',
    '批准后，所有设备都将退出登录，旧 PIN 将失效。'
  ],
  reset_approved: ['PIN reset approved', '已批准重置 PIN'],
  setInitialPin: ['Set PIN', '设置 PIN'],
  setResetPin: ['Save New PIN', '保存新 PIN'],
  signIn: ['Sign In', '登录'],
  unlock: ['Unlock', '解锁'],
  cancelSignIn: ['Cancel Sign-In', '取消登录'],
  active: ['Signed in', '已登录'],
  session: ['This device', '本机设置'],
  lockOnSleep: ['Lock when this device sleeps', '本机休眠时锁定'],
  lock: ['Lock', '锁定'],
  signOut: ['Sign Out', '退出登录'],
  signOutHint: [
    'Sign out to end this session and keep the device paired.',
    '退出会结束本次会话，保留设备配对。'
  ],
  retiring: ['Finishing sign-out', '正在完成退出'],
  securing: ['Finishing lock', '正在完成锁定'],
  pending: [
    'Sign-in will be available after confirmation. Reconnect to continue.',
    '确认完成后才能登录。请保持联网。'
  ],
  disconnect: ['Disconnect Device', '断开设备'],
  disconnectWarning: [
    'This device will need a new invitation and approval. Your other devices stay paired.',
    '这台设备需重新邀请并批准才能使用。其他设备不受影响。'
  ],
  disconnect_pending: ['Disconnect pending', '等待确认断开'],
  awaiting: [
    'Local access has stopped. Reconnect to confirm disconnection.',
    '本机访问已停止。请联网完成断开确认。'
  ],
  confirmed: ['Device disconnected', '设备已断开'],
  unconfirmed: [
    'Disconnection was not confirmed. Ask your administrator to check this device.',
    '断开状态尚未确认，请管理员检查此设备。'
  ],
  offline: ['Offline', '设备离线'],
  reconnect: ['Reconnect to verify access before continuing.', '请重新联网，验证访问权限后再继续。'],
  paused: ['Access paused', '访问已暂停'],
  contact: ['Ask your administrator to restore access.', '请联系管理员恢复访问。'],
  revoked: ['Device access revoked', '设备授权已撤销'],
  reauthorize_required: ['New approval needed', '需要重新批准'],
  rePair: [
    'Ask your administrator for a new invitation to pair this device again.',
    '请向管理员索取新邀请码，重新配对这台设备。'
  ],
  flushRetirement: ['Retry Confirmation', '重试确认'],
  keyUpgrade: [
    'New pairing requires an updated AG desktop app and server. Contact your administrator.',
    '新配对需要新版 AG 桌面应用和服务端，请联系管理员。'
  ],
  replacePairing: ['Use a replacement invitation', '使用换绑邀请'],
  replaceHint: [
    'Use an invitation for this device from AG Web. Your existing pairing stays in place until approval succeeds.',
    '请使用管理员在 AG Web 为这台设备签发的换绑邀请。获批并完成换绑前，原配对仍保留。'
  ],
  reviewKey: [
    'This device key is over 30 days old. Your administrator can choose when to replace it.',
    '本机密钥已使用超过 30 天，管理员可按需安排更换。'
  ],
  assignedLimit: ['Limit', '限额'],
  expires: ['Expires', '到期时间'],
  resets: ['Resets', '重置时间'],
  observed: ['As of', '更新于'],
  '5h': ['5 hours', '5 小时'],
  '1d': ['1 day', '1 天'],
  '7d': ['7 days', '7 天'],
  refreshQuota: ['Refresh Quota', '刷新额度'],
  quota: ['Your shared quota', '你的共享额度'],
  shared: ['Shared across your devices · USD', '所有设备共享 · 美元'],
  quotaUnknown: ['Quota unavailable', '暂时无法获取额度'],
  quotaOld: ['Quota out of date. Refresh to check.', '额度数据已过期，请刷新。'],
  used: ['Used', '已用'],
  left: ['Left', '剩余'],
  windowOnly: ['Time-window quota only', '仅设时段额度'],
  unlimited: ['Unlimited', '不限额'],
  limit: ['Quota reached. Contact your administrator.', '已达到额度上限，请联系管理员。'],
  cancel: ['Cancel', '取消'],
  working: ['Please wait…', '处理中…'],
  denied: ['Request declined. Contact your administrator.', '申请未获批准，请联系管理员。'],
  usedRequest: ['Request already used. Start a new request.', '申请已使用，请重新申请。'],
  changed: ['The request changed. Check the current status.', '申请状态已变更，请核对最新状态。'],
  wrongPin: ['Incorrect PIN. Try again.', 'PIN 不正确，请重试。'],
  pinNeeded: ['Set a PIN to continue.', '请先设置 PIN。'],
  ended: ['Session expired. Sign in again.', '会话已过期，请重新登录。'],
  rate: ['Too many attempts. Wait before trying again.', '尝试次数过多，请稍后重试。'],
  verify: ['Couldn’t verify this device. Contact your administrator.', '无法验证本机，请联系管理员。'],
  model: [
    'This model is unavailable. Choose another available model.',
    '此模型暂不可用，请选择其他可用模型。'
  ],
  invalid: ['Check your entry and try again.', '请检查输入后重试。'],
  cancelled: ['Request cancelled.', '申请已取消。']
} as const

export type Label = keyof typeof words
export const translate = (locale: Locale) => (key: Label) => words[key][locale === 'zh' ? 1 : 0]

const messages = {
  MANAGED_DEVICE_KEY_UPGRADE_REQUIRED: 'keyUpgrade',
  MANAGED_INVALID_REQUEST: 'invalid',
  MANAGED_NOT_AVAILABLE: 'retryLater',
  MANAGED_OWNER_DENIED: 'denied',
  MANAGED_PAIRING_PENDING: 'pairing',
  MANAGED_PAIRING_DENIED: 'denied',
  MANAGED_REQUEST_EXPIRED: 'expired',
  MANAGED_REQUEST_USED: 'usedRequest',
  MANAGED_REVISION_CONFLICT: 'changed',
  MANAGED_DEVICE_REVOKED: 'revoked',
  MANAGED_EMPLOYEE_PAUSED: 'paused',
  MANAGED_REAUTHORIZE_REQUIRED: 'reauthorize_required',
  MANAGED_PIN_REQUIRED: 'pinNeeded',
  MANAGED_PIN_INVALID: 'wrongPin',
  MANAGED_PIN_LOCKED: 'pinLocked',
  MANAGED_PROOF_INVALID: 'verify',
  MANAGED_SESSION_EXPIRED: 'ended',
  MANAGED_LIMIT_REACHED: 'limit',
  MANAGED_ACCESS_UNAVAILABLE: 'retryLater',
  MANAGED_MODEL_UNAVAILABLE: 'model',
  NETWORK_UNAVAILABLE: 'reconnect',
  RATE_LIMITED: 'rate',
  INVALID_INPUT: 'invalid',
  INVALID_PIN_FORMAT: 'badPin',
  BUSY: 'working',
  CANCELLED: 'cancelled',
  SIGNER_UNAVAILABLE: 'verify',
  STORAGE_UNAVAILABLE: 'verify',
  RETIREMENT_PENDING: 'pending'
} as const satisfies Record<string, Label>

export function errorLabel(code: unknown): Label | null {
  if (code == null) return null
  return typeof code === 'string' && Object.hasOwn(messages, code)
    ? messages[code as keyof typeof messages]
    : 'retryLater'
}
