// Static guide copy. Product labels are checked in the bilingual Electron flows.
export const english = [
  {
    key: 'group',
    label: 'Group',
    photo: 'en-locale-profile',
    alt: 'Account settings, the default model group and the shared account balance',
    title: 'Start with an empty workspace',
    body: [
      'Download the sample CSV into an empty folder. Sign in to AG_&gt;, check the pairing code and choose the groups you need. Open that folder as your workspace.',
      'Pick a group beside the message box. For two subagents in <b>one step</b>, choose a group with two tool-capable models, such as GPT and Claude in Symphony. Separate steps can use different groups.',
      'Your profile sets defaults for new chats. Metered groups share one balance. Subscription allowances appear separately. Reading this guide uses no model calls.'
    ]
  },
  {
    key: 'graph',
    label: 'Graph',
    photo: 'en-threads-node',
    alt: 'The draft connects to review. Select a step to change its model and thinking effort.',
    title: 'Pass the draft to the reviewer',
    body: [
      'Open <b>Command graph</b> beside the message box. Choose <b>Draft and review</b>. Select the Draft node and pick a model on the right. Select Review and finalise and choose the second model in the same group.',
      'Keep the line between the steps. The first step reads the table. The second receives that result and asks two subagents to check it independently.',
      'Use the shield at the top right for graph permissions, subagents and model access. Change only what this run needs.'
    ]
  },
  {
    key: 'agents',
    label: 'Agents',
    photo: 'en-threads-team',
    alt: 'Subagents settings for maximum depth and parallel agents',
    title: 'Leave room for two subagents',
    body: [
      'Open the shield and choose <b>Subagents</b>. The main session delegates the final check. It needs a depth of at least 1 and two free parallel slots. Skip this step if both are available.',
      'If a branch needs to delegate again, choose <b>Enable nested tasks</b>. Review the limits, then choose <b>Save plugin settings</b>. The branch itself uses one level.',
      'Saving changes the native plugin limits for all sessions on this account and device.'
    ]
  },
  {
    key: 'models',
    label: 'Models',
    photo: 'en-threads-model-grants',
    alt: 'Two selected models in the same group, ready to grant access together',
    title: 'Allow both models together',
    body: [
      'Open <b>Model access</b>. Check the group, select the two models and choose <b>Allow 2 models</b>. The number depends on your selection. This also enables same-group delegation for the graph.',
      'If the plugin already has access, select <b>Allow same-group delegation</b>. To let subagents use only the step’s own model, keep the defaults.',
      'The grant applies to this account and device. Use <b>Undo this grant</b> to reverse it. Group rules still apply. An empty list can mean the graph needs two different models in one connected group.'
    ]
  },
  {
    key: 'access',
    label: 'Access',
    photo: 'service-english-gateway-bounds',
    alt: 'Graph permissions with a limit of 16 requests per step and workspace edits available',
    title: 'Allow workspace edits for this run',
    body: [
      'Under <b>Graph permissions</b>, set the request limit per step to 16 and choose <b>Workspace edits</b>. Two steps can use up to 32 requests, including subagents and auto review. Title generation may cost extra.',
      'Choose <b>Apply to this run</b>. Keep <code>/ag</code> in the message box and add the task from the next page. When you send, check the group, file access and limits before choosing <b>Run once</b>. All nodes may receive the prompt and attachments.',
      'This permission lasts for one run. Full access is unnecessary. Out-of-scope actions or Always ask may still need approval. Select several nodes to disable their tools together.'
    ]
  },
  {
    key: 'run',
    label: 'Check',
    photo: 'service-english-gateway-trace',
    alt: 'Run graph showing two subagents, their models and the check step’s request count',
    title: 'Check the run and both files',
    body: [
      'Paste this after <code>/ag</code> and a space. Send only when you are ready to pay for actual usage on AG.',
      'In the draft, read “flower counts #1.csv”, list the values in the items column and total them. In the review, delegate to two subagents in parallel. Use two different graph models in the same group. Have both reread the CSV independently and check the sum. One may create only west-review.txt and the other only east-review.txt. Each file should show the calculation and total. Wait for both, compare the files and report here. If access or delegation is blocked, explain why. Do not write the files on their behalf.',
      'Open the run graph from progress and verify the two subagents and models. Both files should show 17 + 26 = 43. Select a flagged step to see what needs attention. Real model behaviour can vary.'
    ]
  }
]
