/** Pure generic repeat expansion. Lowering and binding allocation remain caller-owned. */
export function expandRepeatNode(node, { maxRepeat = 12, recipes } = {}) {
  const repeat = node?.repeat;
  if (repeat === undefined) return null;
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > maxRepeat)
    throw new RangeError(`repeat must be an integer between 1 and ${maxRepeat}`);
  const recipe = recipes?.types?.[node.type];
  if (!recipe?.repeat)
    throw new TypeError(`repeat is unsupported for ${JSON.stringify(node.type)}`);
  if (node.labels && (!Array.isArray(node.labels) || node.labels.length !== repeat))
    throw new TypeError("labels must match repeat");
  return Array.from({ length: repeat }, (_, index) => {
    const item = structuredClone(node);
    delete item.repeat;
    delete item.labels;
    item.label = node.labels?.[index] ?? (node.prefix
      ? `${node.prefix}${index + 1}`
      : node.label
        ? `${node.label} ${index + 1}`
        : `${node.type[0].toUpperCase()}${node.type.slice(1)} ${index + 1}`);
    if (node.binds) item.bind = node.binds[index];
    if (node.actions) item.action = node.actions[index];
    return item;
  });
}
