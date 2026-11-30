export const defaultCreateRecipes = Object.freeze({
  version: 'satsuki-create-recipes/1',
  recipes: {
    'focus-preserve/1': {
      params: {
        path: { type: 'array', required: true },
        focus: { type: 'object', required: true },
        label: { type: 'string', maxLength: 120 },
        literal: { type: 'string', maxLength: 256 },
      },
      composition: {
        rootLayout: 'column', pathParam: 'path', bodyParam: 'focus',
        pathRules: { accordion: { requiredParam: 'label', properties: { title: { $param: 'label' }, open: true } } },
        suffix: [{ type: 'card', id: 'preserve-card', items: [
          { type: 'input', id: 'preserve-input', label: 'Preserved query', bind: 'host_input' },
          { type: 'button', id: 'preserve-action', label: 'Commit', action: 'commit' },
        ] }],
        optionalBefore: { param: 'literal', parentId: 'preserve-card', beforeId: 'preserve-input',
          node: { type: 'text', id: 'literal-control', text: { $param: 'literal' } } },
      },
    },
    'search-results': {
      params: {
        title: { type: 'string', required: true, maxLength: 120 },
        query: { type: 'string', required: true, maxLength: 120 },
        results: { type: 'string', required: true, maxLength: 120 },
        action: { type: 'string', required: true, maxLength: 120 },
      },
      plan: { op: 'create', layout: 'column', items: [
        { type: 'heading', id: 'title', text: { $param: 'title' } },
        { type: 'input', id: 'query', label: 'Search', bind: { $param: 'query' } },
        { type: 'button', id: 'submit', label: 'Search', action: { $param: 'action' } },
        { type: 'list', id: 'results', bind: { $param: 'results' } },
      ] },
    },
  },
});
