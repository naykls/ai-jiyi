// 0.17.1：把年轮旧式工具定义转成 DSH 0.3 的 ToolDefinition 契约。
// 旧式：parameters 是 { 名字: { type, required?, description?, enum? } } 参数表；
//        output 是函数（返回 { kind:'text', text }）。
// 新式：parameters 必须是 JSON Schema 对象；output 必须是 { schema, render(args, value) }，
//       execute(args, exec) 返回可序列化的值（我们的工具都返回字符串）。
// 不转的话 tools.register 会抛 TypeError，被 reg 的 catch 吞成一条 warn，工具静默全丢。

function toJsonSchema(parameters) {
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
    return { type: 'object', properties: {} };
  }
  // 已经是 JSON Schema 的样子就原样用
  if (parameters.type === 'object' || (parameters.properties && typeof parameters.properties === 'object')) {
    return parameters;
  }
  const properties = {};
  const required = [];
  for (const [key, spec] of Object.entries(parameters)) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      properties[key] = { type: 'string' };
      continue;
    }
    const { required: isRequired, ...rest } = spec;
    const prop = { ...rest };
    if (!prop.type && !prop.enum && !prop.oneOf && !prop.anyOf) prop.type = 'string';
    properties[key] = prop;
    if (isRequired === true) required.push(key);
  }
  const schema = { type: 'object', properties };
  if (required.length) schema.required = required;
  return schema;
}

export function normalizeToolDef(def) {
  if (!def || typeof def !== 'object') throw new TypeError('tool definition must be an object');
  if (typeof def.name !== 'string' || !def.name) throw new TypeError('tool definition needs a name');
  if (typeof def.execute !== 'function') throw new TypeError(`tool "${def.name}" needs execute()`);
  const outputSchema = { type: 'string' };
  return {
    name: def.name,
    description: String(def.description ?? ''),
    parameters: toJsonSchema(def.parameters),
    output: {
      schema: outputSchema,
      render: (_args, value) => {
        const text = typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
        return [{ type: 'text', text }];
      },
    },
    execute: async (args, exec) => def.execute(args && typeof args === 'object' ? args : {}, exec),
  };
}
