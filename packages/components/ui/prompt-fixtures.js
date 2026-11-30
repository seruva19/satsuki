export const defaultPromptExamples = Object.freeze([
  Object.freeze({
    user: { request: 'Show a heading Hello and a welcome paragraph.', data: {}, actions: [], state: {} },
    assistant: { version: '1', root: { id: 'welcome', type: 'column', children: [
      { id: 'title', type: 'heading', text: 'Hello' },
      { id: 'intro', type: 'text', text: 'Welcome to your workspace.' },
    ] } },
  }),
  Object.freeze({
    user: { request: 'Show my tasks and an editable focus.', data: { tasks: ['Check facts'] }, actions: [], state: { focus: '' } },
    assistant: { version: '1', root: { id: 'workspace', type: 'column', children: [
      { id: 'tasks', type: 'list', bind: 'tasks' },
      { id: 'focus', type: 'input', label: 'Focus', bind: 'focus' },
    ] } },
  }),
]);

export const defaultPromptKit = Object.freeze({
  catalogId: 'satsuki-default-ui',
  examples: Object.freeze({
    'satsuki-ast/1': defaultPromptExamples,
  }),
});
