import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { output } from './runtime.mjs'

export function writeReport({
  version,
  setup,
  summary,
  suite,
  editor,
  mixed,
  receipts,
  live,
  devices,
  speech
}) {
  const escape = value =>
    String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  const fmt = n => Number(n).toLocaleString('en-US')
  const shot = (file, title, description) => {
    const source = `evidence/native/${file}.png`
    if (!suite.files[file + '.png']) throw Error('Missing screenshot ' + file)
    return `<figure><a href="${source}"><img loading="lazy" src="${source}" alt="${escape(title)}"></a><figcaption><b>${escape(title)}</b>${escape(description)}</figcaption></figure>`
  }
  const gallery = items => `<div class="gallery">${items.map(row => shot(...row)).join('')}</div>`
  const home = suite.files['ag-motion.mp4']
    ? `<figure><video controls muted playsinline preload="metadata" aria-label="AG 标志与侧栏的原生同步动效" poster="evidence/native/hub-rest.png" src="evidence/native/ag-motion.mp4"></video><figcaption><b>AG_&gt; 同步动效</b>按播放查看左上角方块、字标和首页标志同时进入 ASCII 状态再复原。系统开启减少动态效果时保持静止。<a href="evidence/native/ag-motion.mp4">打开无声录屏</a></figcaption></figure>`
    : shot('hub-rest', '新会话与账户余额', '沿用原生工作区结构。系统减少动态效果时保留静止的 AG 标志。')
  const names = {
    chain: '单链',
    funnel: '扇出与汇合',
    dense: '密集分层',
    weave: '跨层交织',
    single: '单组并发约束',
    islands: '独立输出'
  }
  const peak = Math.max(...editor.results.map(r => r.opened))
  const bars = editor.results
    .map(
      r =>
        `<tr><th>${escape(names[r.kind] ?? r.kind)}</th><td>${fmt(r.vertices)}</td><td>${fmt(r.links)}</td><td class="graph"><span style="width:${((r.opened / peak) * 100).toFixed(2)}%"></span></td><td>${fmt(r.opened)} ms</td><td>${fmt(r.p95)} ms</td></tr>`
    )
    .join('')
  const html = `<!doctype html><html lang="zh-CN">
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; media-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>AG_&gt; ${escape(version)} · Windows 验收</title>
<style>
:root{--paper:#fff;--ink:#151515;--low:#585858;--rule:#c8c8c8;--hint:#0b756a;--ink2:#edf6f5;color-scheme:light dark}
body{background:var(--paper);color:var(--ink);font:15px/1.7 "Microsoft YaHei UI","PingFang SC",system-ui,sans-serif;margin:0}
body>header,main,footer{width:min(1152px,91%);margin:auto}
header{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center;padding:18px 0;border-bottom:1px solid}
header b,code,small,.metric,td,nav{font-family:Consolas,monospace;font-variant-numeric:tabular-nums}
header b{font-size:20px}header i{color:#f9a03f;font-style:normal}
nav{display:flex;flex-wrap:wrap;gap:16px}a{color:inherit;text-decoration-thickness:1px;text-underline-offset:.25em}a:hover{color:var(--hint)}a:focus-visible{outline:2px solid var(--hint);outline-offset:4px}
small{letter-spacing:.06em;font-size:13px;color:var(--hint)}h1{font-size:clamp(29px,4vw,52px);letter-spacing:-.04em;line-height:1.24;margin:12px 0 16px}h2{margin:2px 0 12px;font-size:25px;line-height:1.42}h3{font-size:17px;margin:14px 0 4px}
p{margin:6px 0 16px;max-width:76ch;color:var(--low)}b{font-weight:600;color:var(--ink)}section{padding:36px 0;border-bottom:1px solid var(--rule);scroll-margin:12px}
figure{margin:0;min-width:0}figure a{display:block;border:1px solid var(--rule);line-height:0}img,video{width:100%;height:auto}video{display:block;border:1px solid var(--rule);box-sizing:border-box}figcaption{font-size:14px;margin-top:10px;color:var(--low)}
figcaption b{display:block;margin-bottom:2px}code{overflow-wrap:anywhere;font-size:.96em}.intro,.gallery{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:26px;align-items:start}
.intro{grid-template-columns:minmax(0,4fr) minmax(0,5fr);align-items:center;gap:36px}.intro ol{padding-left:1.35em}.intro li{margin:7px 0}
.frame{overflow-x:auto}table{width:100%;border-collapse:collapse;text-align:right;font-size:14px}th,td{padding:9px;border-bottom:1px solid var(--rule);white-space:nowrap}th:first-child{text-align:left;font-weight:500}
td.graph{width:40%;min-width:100px;text-align:left}td.graph span{display:inline-block;height:8px;background:var(--hint)}.caption{font-size:13px;margin:10px 0 22px}
.details{border-left:3px solid #F9A03F;padding:0 0 0 16px;margin:18px 0}footer{padding:28px 0 48px;color:var(--low);font-size:13px}
@media(max-width:780px){.intro,.gallery{grid-template-columns:1fr}section{padding:26px 0}.graph{display:none}}
@media(prefers-color-scheme:dark){:root{--paper:#101010;--ink:white;--low:#c7c7c7;--rule:#505050;--hint:#72cfc3}}
@media print{section{break-inside:avoid}header nav{display:none}}
</style>
<header><b>AG<i>_</i>&gt;</b><nav><a href="#account">账户</a>${devices ? '<a href="#management">设备</a>' : ''}<a href="#tools">权限与文件</a><a href="#extensions">插件</a><a href="#graph">指挥</a><a href="#permissions">子智能体</a><a href="#load">压力测试</a>${live ? '<a href="#service">正式调用</a>' : ''}<a href="#receipts">安装与记录</a></nav></header>
<main>
<section class="intro"><div><small>WINDOWS x64　/　${escape(version)}　/　本机审阅</small>
<h1>在原生会话里<br>调度多个模型</h1>
<ol><li>用 AG 登录，核对浏览器中的账户和配对码。</li><li>选择工作目录，在输入框设定访问模式。</li><li>直接对话，或打开指挥画布给不同模型分工。</li></ol>
<p class="details">程序连接正式 AG，模型调用按站内用量计费。本页的界面验收使用隔离账户和固定响应，截图中的姓名、分组与余额均为示例。点击截图可查看原图。</p></div>
${home}</section>
<section id="account"><small>01　/　AG ACCOUNT</small><h2>默认值与当前会话可以分开设置</h2>
<p>账户余额按账户汇总。订阅额度按适用计划另列。隐藏金额时，悬停提示也会隐藏。重启不重复索取有效授权。</p>
${gallery([
  ['hub-account', 'AG_> 账户', '侧栏给出简短金额。精确值、所选密钥的用量及站内入口集中在设置。'],
  ['hub-account-narrow', '紧凑账户页', '选项、同步和保存按钮在窄窗口下均可见，金额可按需隐藏。'],
  ['studio-group', '本次会话', '改变分组和模型，不改其他会话。'],
  ['studio-subscription', '订阅额度', '分开显示账户余额与订阅周期。'],
  ['hub-device', '设备与密钥', '设备识别码与备注分开。可在本机暂停某一分组，保留其他分组。'],
  ['hub-device-narrow', '小窗口', '页签、长识别码与启用开关均留在可视宽度内。'],
  ['hub-extensions-narrow', '紧凑窗口', '图标、文字及开关沿同一基线排列。'],
  ['hub-dark', '原生外观设置', '主题联动工作台、窗口底色和历史任务。']
])}</section>
${
  devices
    ? `<section id="management"><small>LOCAL SERVICE　/　独立验证，未上线</small>
<h2>主管按设备分配可用密钥</h2>
<p>在隔离站用两份独立签名和一个全新的 Electron 配置，连接真实 PostgreSQL 和 Redis 核对授权。仅允许用户本人已同意并由主管明确分配的组。实测拒绝跨账户密钥、过期策略和未分配设备，撤销不会删除主管选用的已有密钥。本次未启动上游，模型请求为零。</p>
<p class="details">隔离目录中 Claude 与 GPT 专属组分别有 ${fmt(devices.groups.catalogs.anthropic)} 和 ${fmt(devices.groups.catalogs.openai)} 个模型，Composite 共 ${fmt(devices.groups.catalogs.composite)} 个。实测两个设备共用同一账户余额。给一把密钥设置更小的限额后，另一组余额保持不变。窄授权不会解锁其他分组，收回一台设备的权限也不会中断另一台。</p>
<div class="gallery">
<figure><a href="evidence/device-waiting.png"><img loading="lazy" src="evidence/device-waiting.png" alt="等待主管分配"></a><figcaption>新设备提示等待分配。客户端代号与后台登记一致，未分配时没有模型调用权限。</figcaption></figure>
<figure><a href="evidence/device-supervised.png"><img loading="lazy" src="evidence/device-supervised.png" alt="已分配的三个分组"></a><figcaption>重启后无需再次配对。备注和暂停的分组保持不变，随后恢复并退出撤销。</figcaption></figure>
<figure><a href="evidence/device-admin.png"><img loading="lazy" src="evidence/device-admin.png" alt="主管分配密钥"></a><figcaption>选择设备与现有密钥，复核影响后保存。示例资料均为测试生成。</figcaption></figure>
<figure><a href="evidence/device-admin-mobile.png"><img loading="lazy" src="evidence/device-admin-mobile.png" style="max-width:390px" alt="窄屏主管设置"></a><figcaption>在 390 像素宽度下检查长设备识别码与复核按钮。</figcaption></figure>
</div></section>`
    : ''
}
<section id="tools"><small>02　/　HARNESS</small><h2>工具由原生引擎执行</h2>
<p>在临时工作区实际验证了项目指令、技能、文件读写、审批和终端。标准模式下的普通答复不会自动生成相同内容的附件。</p>
${gallery([
  ['direct-read', '普通会话', '对话留在上方。读取文件前核对操作和相对路径。'],
  ['direct-write-small', '窄屏审批', '85 行内容可以滚动，原始参数可核对。实际拒绝后未写入 proposal.md。'],
  ['studio-approve-narrow', '指挥任务', '在审批位置同时呈现本轮目标和请求授权的步骤。'],
  [
    'task-hint',
    '右栏展开',
    '工具栏随可用宽度精简，悬停显示说明。在 16 种宽度下交叉检查「每次询问」「工作区内修改」与语音开关，共 64 种组合。'
  ],
  ['studio-approve', '子任务请求批准', '主会话呈现工具和参数。拒绝时不会读取受保护的示例文件。'],
  [
    'task-opening',
    '打开指定文件',
    '技能读取 CSV，工具写入 result.md，原生侧栏打开结果。随后普通追问新增文件为零。'
  ],
  ['hub-plugins', '插件目录', '保留官方安装入口。本轮未安装外部插件。'],
  ['hub-side', '工作区入口', '文件、终端、浏览器与更多工具在默认宽度下等高对齐，保留原生快捷键。'],
  ['hub-terminal', '内置终端', '在临时目录验证真实终端输入、输出与工作路径。']
])}</section>
<section id="extensions"><small>PLUGINS　/　OFFLINE AUDIO</small>
<h2>听写和朗读在本机完成</h2>
<p>安装包含本地识别所需的三份文件，共 ${fmt(speech.modelBytes)} 字节。打开插件里的「语音输入」后选择麦克风与语言。录音停止后先校对草稿，手动发送。云端识别需单独选择并授权。</p>
<p class="details">本次在 Windows 离线测试中使用合成中文音频和虚拟输入。识别草稿为「${escape(speech.draft)}」。验证 ${fmt(speech.voices)} 个已安装音色、静音试听和停止。未打开物理麦克风，未向模型发送录音或草稿。</p>
${gallery([
  ['voice-settings', '语音输入', '本地识别为默认值。选定输入源和语言后，重新打开设置仍然保留。'],
  ['voice-draft', '听写草稿', '经真实离线引擎识别后显示在原生输入框。'],
  ['voice-read', '朗读', '沿用原生朗读控件，使用系统安装的音色。'],
  [
    'voice-computer',
    '自动电脑操作',
    '官方 Windows 组件在测试配置里启用后再次关闭。核对权限、动画和预览开关，未操作用户桌面。'
  ],
  [
    'hub-more',
    '官方扩展',
    '21 个插件详情在 1250 与 713 两种宽度逐页核对。42 行组件的图标、字号与间距一并检查。'
  ],
  [
    'hub-connectors',
    '原生连接器目录',
    '七个官方连接器使用独立标记。已在本地打开目录与详情，没有安装或授权外部连接器。'
  ],
  ['hub-subagent', '插件详情', '继承同一字号、直角和控件网格，保留配置与帮助入口。']
])}</section>
<section id="graph"><small>03　/　COMPOSITE</small><h2>一个会话，一张可以重用的指挥图</h2>
<p>保存布局或划出一块复用都不调用模型。输入 <code>/ag</code> 使用本会话布局。输入 <code>/ag-auto</code> 按当前文字匹配用户设定，确认后才运行。</p>
${gallery([
  ['studio-canvas', '节点与连线', '按步骤指定分工、模型和分组。标题和色标区分模型系列，缩小时保留整块纯色。'],
  ['studio-subgraph', '提取与拼接', '3 个节点和 2 条内部连线可独立保存，插入及撤销都不改变原图。'],
  ['studio-router', '按任务匹配布局', '绑定自己的布局。拒绝确认和已下架模型均为零次推理。'],
  ['studio-replay', '最近一次执行', '从原生历史重新打开执行结果，保留当时的步骤和几何位置。']
])}</section>
<section id="permissions"><small>03.1　/　DELEGATION</small><h2>在图上分配权限，回到会话核对结果</h2>
<p>点画布右上角的盾牌，选择跟随会话、只读、工作区内修改、每次询问、自动审查或完全访问。每步的上限包含其子智能体。禁用工具的节点只处理输入。切换预设只对本轮执行生效。插件的模型授权与深度设置对本机当前账户的其他会话也生效，需主动保存。</p>
${gallery([
  [
    'diagram-menu',
    '一张图统一设置',
    '每步可选 4、8、16 或 32 次请求。采用每次询问时，具体操作仍交给你决定。'
  ],
  ['diagram-batch', '选中的步骤禁用工具', '批量收紧权限，即使全图选择完全访问也会拦截这些步骤的工具。'],
  ['diagram-team', '子智能体', '原生插件管理深度和并行上限。图纸只允许在同一个已授权分组内委派。'],
  ['diagram-authorize', '勾选模型后一次授权', '支持撤销刚保存的变更。默认模型和原有清单保留。'],
  [
    'diagram-child-approve',
    '在父会话核对委派',
    '可以同时看到目标模型、请求内容和当前会话。拒绝写入时测试文件保持不存在。'
  ],
  [
    'diagram-parallel-children',
    '等待两份结果',
    '两个子智能体在同一步内并行复核。测试用固定响应，实际调度、工具与审批由原生引擎执行。'
  ],
  [
    'diagram-resumed',
    '继续追问',
    '同一子智能体两次完成，计数区分续接和新建。其他步骤不能唤醒该图纸留在会话中的子智能体。'
  ],
  ['diagram-audit-model', '定位受限操作', '跳到对应步骤，核对图外模型调用被拦截的原因。']
])}</section>
<section id="load"><small>04　/　GRAPH TESTS</small><h2>密集图的操作与依赖核对</h2>
<div class="frame"><table><thead><tr><th>形态</th><th>节点</th><th>连线</th><th class="graph">打开耗时</th><th>实测</th><th>缩放帧 P95</th></tr></thead><tbody>${bars}</tbody></table></div>
<p class="caption">本机 Windows，测试窗口无焦点，使用可见渲染状态。每种形态一次打开测量，条形按本轮最长时间缩放。另以 ${fmt(mixed.plots.length)} 张随机图检验 ${fmt(mixed.nodeCount)} 个步骤、${fmt(mixed.comparisons)} 条依赖，实际模型请求 0 次。结果不代表模型延迟或吞吐量。</p>
${gallery([
  ['studio-dense', '密集分层', '全图显示依赖方向，点选节点可核对直接来源。'],
  ['studio-weave', '跨层交织', '缩放、分区、选中、高亮和只读回放共用坐标。']
])}</section>
${
  live
    ? `<section id="service" class="intro"><div><small>05　/　2026-12-12 · 早期正式验证</small><h2>真实模型与账户账单</h2>
<p>在正式 AG 的交响组内，Claude 获得单次读取许可并返回合计 43。另一次三步任务由 GPT、DeepSeek 和 Kimi 依次完成。两份站内用量均已核对，撤销后设备请求均返回 401。</p>
<p><b>${fmt(live.requests)} 次请求　${fmt(live.tokens)} Token　$${live.cost.toFixed(10)}</b></p>
<p class="details">以上调用来自 0.4.0，当前安装包未复跑。三步任务由当时的 AG 调度器执行。当前原生插件组合用隔离协议另验，未再次消费正式额度。</p></div>
<figure><a href="evidence/native-live.png"><img loading="lazy" src="evidence/native-live.png" alt="正式 Claude 读取测试结果"></a><figcaption>早期原生会话 · 临时 CSV · TOTAL=43</figcaption></figure></section>`
    : ''
}
<section id="receipts"><small>WINDOWS　/　LOCAL BUILD</small><h2>安装与检验记录</h2>
<p>测量 Windows 系统按钮和可用标题栏。除本机缩放外，在测试进程中分别指定 100%、125%、150%、175%、200% 五档缩放。核对工作区和历史任务的四种窗口宽度，以及最大化、最小化与还原时的边界。以下四图由 Windows 输出测试程序的完整窗口，含系统按钮。其他章节展示原生内容区。</p>
${gallery([
  ['frame-native', '原生工作区', '静态 AG 图形保留在标题栏。侧栏小方块和 AG_> 共用首页动效时钟。'],
  ['frame-native-narrow', '窄窗口', '侧栏自动收起。文字收起时保留按钮、提示和键盘名称。'],
  ['frame-native-dark', '深色模式', '标题栏跟随工作区外观。左右侧栏开关沿同一水平线。'],
  ['frame-native-rail', '折叠侧栏', '图形和头像与首行标记在同一中线上。']
])}
<p>逐文件核对 ${fmt(setup.files)} 项，验证冷启动、匿名能力接口 HTTP ${setup.publicCapabilityStatus}、卸载清理、原路径重装、非空目录保护和用户自建文件保留。测试入口与生产程序分开。安装包未签名，未公开发布。本页展示 Windows x64 的验收记录。Apple Silicon 另有独立的打包和隐藏运行记录。Linux 尚未验证。</p>
<p>${summary.pinnedFiles} 份上游源码输入，${summary.profileRows} 条原生配置在随包 ${summary.packages} 个模块中可定位。部分入口受预设和服务条件控制。${suite.runs.length} 组桌面测试的 ${Object.keys(suite.files).length} 份回执在下列清单中逐项登记。</p>
<nav>${receipts.map(key => `<a href="evidence/${key}.json">${key}</a>`).join('')}<a href="SHA256SUMS">SHA256SUMS</a></nav>
<p>安装程序 SHA-256<br><code>${escape(setup.installerSHA256)}</code></p></section>
</main><footer>AG_&gt;　·　${escape(summary.release)}　·　本地验证记录</footer></html>`
  writeFileSync(join(output, 'report.html'), html + '\n')
}
