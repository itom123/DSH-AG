// Native DSH user-invocable skills. Ordinary chat still uses the selected
// model and its own tool policy. No additional request or background agent.
export const visualContext = [
  'AG_> supports inline visuals. When helpful, give a complete fenced mermaid block (flowchart, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, xychart) or static, self-contained fenced svg. No HTML, scripts, external assets or Mermaid directives.',
  'For data charts use a fenced chart block with JSON like {"type":"bar","labels":["A","B"],"series":[{"name":"Count","values":[1,2]}]}. Types: bar, horizontalBar, line, pie, doughnut, scatter (omit labels and use [x,y] pairs). Use actual data.',
  'For an existing image use ![caption](<absolute local path>) with a full drive on Windows. Do not invent files. Put ordinary replies and visuals in chat. Save a separate deliverable when asked. Use only available tools and respect permissions. Rendering a diagram and synthesizing a new photograph require different capabilities.'
].join('\n')

const tasks = [
  [
    'diagram',
    '画出结构、流程或时序关系',
    'Map a structure, flow or sequence',
    'Choose a diagram type for the question. Derive labels and edges from the supplied evidence. Produce a readable inline Mermaid diagram with a single direction, short labels and a concise takeaway. Split dense graphs into an overview and details. Distinguish observations from proposed links.'
  ],
  [
    'chart',
    '将真实数据绘成可交互图表',
    'Plot the data as an interactive chart',
    'Identify the metric, units, range, and comparison. Check totals and missing values. Produce an inline chart block per the AG_> format. Use a bar for categories, line for time or scatter for paired measurements. Explain one significant pattern and any limitation. If there is no data, ask for it.'
  ],
  [
    'image',
    '通过 AG 生图，提交前确认模型、尺寸和费用',
    'Generate an image with AG. Review the model, size and charge first.',
    'For a new still picture use ag_generate_image when available. Use the exact user-selected --model and --size options when present. Exclude the command and options from the image prompt. If a requested AG model is unavailable or cancelled, stop. Do not use another service or a different model. This AG tool does not edit images. Use a different authorized tool only if the user requested it. Do not send private files to other services or spend outside the requested action. Show the returned image inline and verify that the file exists. If no image tool is available, explain that a writable local session and an image-enabled AG group are required. Point to /visuals to inspect access. Do not elevate permissions. Offer vector artwork only when it suits the request. Do not pretend a prompt or a diagram is a generated image.'
  ],
  [
    'brief',
    '在开始工作前对齐目标、资料与验收标准',
    'Frame the objective, evidence and acceptance checks',
    'Derive the objective, audience, materials, constraints and a test for completion from the conversation. Identify one decision that changes the result. Draft a short actionable brief, separate open questions from assumptions, and avoid requesting information already supplied.',
    'Restate intent and clarify the objective. 复述意图，复述目标。'
  ],
  [
    'investigate',
    '从证据定位问题并建议最小修复',
    'Trace a problem to evidence and a minimal fix',
    'Start with the observed symptom. Use permitted read-only tools to look for a reproduction and a contrasting example. Test the leading explanation against the evidence. Report the causal chain, the smallest useful fix and a way to verify it, with sources and uncertainty.'
  ],
  [
    'compare',
    '用相同标准评估多个方案',
    'Compare alternatives against the same criteria',
    'Extract the decision and define a small set of criteria. Judge each alternative against the same evidence, including cost, risk, reversibility and important unknowns. Present a short comparison and the circumstance that would change the recommendation.'
  ],
  [
    'check-work',
    '检查交付物、证据和遗漏',
    'Review a deliverable for gaps and regressions',
    'Review the requested material without editing it. Check each requirement against an observable outcome. Look for edge cases, failure recovery and evidence gaps. Put concrete problems first, with references, consequences and reproducible checks. Distinguish untested points from confirmed failures.',
    'Verify work and check results. 验证结果，核对工作。'
  ],
  [
    'handoff',
    '整理可继续执行的交接摘要',
    'Prepare a handoff another session can continue',
    'Summarize the objective, confirmed decisions, active constraints, changed files, checks run and their results. List only necessary open questions and the next concrete action. Omit secrets and unrelated personal data. Keep this in chat unless a file or transfer was requested.'
  ]
]

export function workflowSkills(english) {
  return tasks.map(([name, zh, en, content, whenToUse]) => ({
    name,
    source: 'runtime',
    provider: 'ag-workflows',
    description: english ? en : zh,
    ...(whenToUse ? { whenToUse } : {}),
    invocation: { userInvocable: true, modelInvocable: false },
    content
  }))
}
