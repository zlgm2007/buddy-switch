import type { AnthropicRequest } from './translator.ts';

type Dict = Record<string, unknown>;
const object = (x: unknown): x is Dict => !!x && typeof x === 'object' && !Array.isArray(x);
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid tool protocol');
}

// Only accept a complete, standalone envelope. Never interpret examples embedded in prose.
export function dsmlCalls(raw: string) {
  let body = raw.trim();
  const start = /^<([｜|]{1,2}DSML[｜|]{1,2}) calls>/.exec(body);
  check(start && body.length <= 1000000);
  const mark = start[1];
  const end = '</' + mark + ' calls>';
  check(body.endsWith(end));
  body = body.slice(start[0].length, -end.length).trim();
  const calls: {name:string;input:Dict}[] = [];
  const take = (prefix: string) => {
    check(body.startsWith(prefix));
    body = body.slice(prefix.length).trimStart();
  };
  while (body) {
    check(calls.length < 16);
    take('<' + mark + ' invoke ');
    const call = /^name="([\w.-]+)">/.exec(body);
    check(call);
    take(call[0]);
    const input: Dict = Object.create(null);
    while (body.startsWith('<' + mark + ' parameter ')) {
      take('<' + mark + ' parameter ');
      const param = /^name="([\w.-]+)" string="(true|false)">/.exec(body);
      check(param && !Object.hasOwn(input, param[1]));
      body = body.slice(param[0].length);
      const close = '</' + mark + ' parameter>';
      const pos = body.indexOf(close);
      check(pos >= 0);
      const value = body.slice(0,pos);
      check(!/<\/?[｜|]+DSML|<\/?buddy2_tool_call>/.test(value));
      input[param[1]] = param[2] === 'true' ? value : JSON.parse(value);
      body = body.slice(pos);
      take(close);
    }
    take('</' + mark + ' invoke>');
    calls.push({name:call[1],input});
  }
  check(calls.length);
  return calls;
}

function validate(value: unknown, schema: Dict, depth = 0) {
  check(depth < 32);
  if (Array.isArray(schema.anyOf)) {
    check(schema.anyOf.some(option => {
      if (!object(option)) return false;
      try { validate(value, option, depth + 1); return true; }
      catch { return false; }
    }));
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number') check(value.length >= schema.minLength);
    if (typeof schema.maxLength === 'number') check(value.length <= schema.maxLength);
  }
  if (typeof value === 'number') {
    check(Number.isFinite(value));
    if (typeof schema.minimum === 'number') check(value >= schema.minimum);
    if (typeof schema.maximum === 'number') check(value <= schema.maximum);
  }
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (schema.type) check(types.includes(type) || (types.includes('integer') && Number.isSafeInteger(value)));
  if (Array.isArray(schema.enum)) check(schema.enum.includes(value));
  if (Array.isArray(value) && object(schema.items)) {
    for (const item of value) validate(item, schema.items, depth+1);
  }
  if (!object(value)) return;
  const props = object(schema.properties) ? schema.properties : {};
  if (Array.isArray(schema.required)) for (const key of schema.required) check(Object.hasOwn(value,key));
  for (const [key,v] of Object.entries(value)) {
    check(!['__proto__','constructor','prototype'].includes(key));
    if (Object.hasOwn(props,key)) {
      const sub = props[key];
      if (object(sub)) validate(v,sub,depth+1);
    } else {
      check(schema.additionalProperties !== false && (depth > 0 || !schema.properties || !!schema.additionalProperties));
      if (object(schema.additionalProperties)) validate(v,schema.additionalProperties,depth+1);
    }
  }
}

export function validateCall(req: AnthropicRequest, name: unknown, input: unknown) {
  const tool = req.tools?.find(t => t.name === name);
  check(tool && object(input) && req.tool_choice?.type !== 'none');
  if (req.tool_choice?.type === 'tool') check(name === req.tool_choice.name);
  validate(input, tool.input_schema || {});
}
