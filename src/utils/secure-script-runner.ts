import type { Expect, Page } from "@playwright/test";
import { Node, parse } from "acorn";
import { lookup } from "node:dns/promises";
import { logger } from "../logger";
import { resolvePage } from "./index";
import type { PageInput } from "../types";

// =============================================================================
// 允许的方法配置
// =============================================================================

/**
 * 可直接在 `page` 上调用以开启定位器链的方法。
 */
const ALLOWED_START_METHODS = new Set([
  // 定位器方法
  "locator",
  "getByRole",
  "getByText",
  "getByLabel",
  "getByPlaceholder",
  "getByTestId",
  "getByAltText",
  "getByTitle",
  // Frame 方法
  "frameLocator",
]);

/**
 * 可对 expect(locator) 调用的断言方法。
 */
const ALLOWED_EXPECT_ASSERTION_METHODS = new Set([
  // 文本断言
  "toContainText",
  "toHaveText",
  // 可见性断言
  "toBeVisible",
  "toBeHidden",
  // 状态断言
  "toBeEnabled",
  "toBeDisabled",
  "toBeChecked",
  "toBeEditable",
  "toBeEmpty",
  "toBeFocused",
  // 属性断言
  "toHaveAttribute",
  "toHaveClass",
  "toHaveCSS",
  "toHaveId",
  // 值断言
  "toHaveValue",
  "toHaveValues",
  // 数量断言
  "toHaveCount",
  // 截图断言
  "toHaveScreenshot",
  // 附加断言
  "toBeAttached",
  // 角色断言
  "toHaveRole",
  // 无障碍名称或描述
  "toHaveAccessibleName",
  "toHaveAccessibleDescription",
  // 通用断言
  "toBe",
  "toEqual",
  "toBeTruthy",
  "toBeFalsy",
  "toBeNull",
  "toBeUndefined",
  "toBeDefined",
  "toBeNaN",
  "toContain",
  "toMatch",
  "toHaveLength",
]);

/**
 * 可在定位器上链式调用以进一步缩小选择范围的方法。
 * 注意：排除 `and` 和 `or`，因为它们需要定位器参数，
 * 而当前实现无法将其作为字面量创建。
 */
const ALLOWED_LOCATOR_CHAIN_METHODS = new Set([
  "first",
  "last",
  "nth",
  "filter", // Note: `has`/`hasNot` options won't work (require locators), but `hasText`/`hasNotText` work
  "locator",
  "getByRole",
  "getByText",
  "getByLabel",
  "getByPlaceholder",
  "getByTestId",
  "getByAltText",
  "getByTitle",
]);

/**
 * 执行交互的操作方法（必须位于链的末尾）。
 * 注意：排除 `dragTo`，因为它需要定位器参数，
 * 而当前实现无法将其作为字面量创建。
 */
const ALLOWED_ACTION_METHODS = new Set([
  "click",
  "dblclick",
  "fill",
  "type",
  "press",
  "check",
  "uncheck",
  "hover",
  "focus",
  "blur",
  "selectOption",
  "clear",
  "scrollIntoViewIfNeeded",
  "waitFor",
  "isVisible",
  "isEnabled",
  "isChecked",
  "textContent",
  "innerText",
  "innerHTML",
  "getAttribute",
  "inputValue",
  "count",
]);

/**
 * 可直接在 `page` 上调用的方法（不属于定位器链）。
 * 包括导航、等待等页面级操作。
 * 注意：排除 `waitForFunction`，因为它需要函数参数，
 * 而当前实现无法将其作为字面量创建。
 */
const ALLOWED_PAGE_METHODS = new Set([
  // 导航
  "goto",
  "reload",
  "goBack",
  "goForward",
  // 等待
  "waitForLoadState",
  "waitForURL",
  "waitForTimeout",
  "waitForSelector",
  // 页面状态
  "title",
  "url",
  "content",
  // 截图
  "screenshot",
  // 其他
  "close",
  "bringToFront",
  "setViewportSize",
]);

/**
 * 可对 page.keyboard 调用的方法
 */
const ALLOWED_KEYBOARD_METHODS = new Set(["press", "type", "down", "up", "insertText"]);

/**
 * 可对 page.mouse 调用的方法
 */
const ALLOWED_MOUSE_METHODS = new Set(["click", "dblclick", "down", "up", "move", "wheel"]);

/**
 * 可对 context（BrowserContext）调用的方法。
 * 内部通过 page.context() 访问。
 */
const ALLOWED_CONTEXT_METHODS = new Set([
  // Cookie
  "cookies",
  "addCookies",
  "clearCookies",
  // 存储
  "storageState",
  // 权限
  "clearPermissions",
  // 地理位置
  "setGeolocation",
  // 其他
  "setOffline",
  "waitForEvent",
]);

/**
 * 可对 browser 调用的方法。
 * 内部通过 page.context().browser() 访问。
 */
const ALLOWED_BROWSER_METHODS = new Set(["isConnected", "version"]);

/**
 * 可对 console 调用的日志方法。
 */
const ALLOWED_CONSOLE_METHODS = new Set(["log"]);

/**
 * 可对 fetch 返回的 Response 对象调用的方法。
 */
const ALLOWED_RESPONSE_METHODS = new Set(["json", "text", "arrayBuffer", "blob"]);

/**
 * fetch 请求允许使用的 HTTP 方法。
 */
const ALLOWED_FETCH_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

/**
 * fetch 请求中被阻止的主机（localhost/回环地址）。
 */
const BLOCKED_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "::1"]);

/**
 * 用户脚本中禁止使用的保留变量名。
 */
const RESERVED_VARIABLE_NAMES = new Set([
  "page",
  "context",
  "browser",
  "console",
  "expect",
  "process",
  "require",
  "import",
  "fetch",
  "eval",
  "Function",
]);

/**
 * 计算表达式中允许使用的构造函数。
 * 仅允许安全且无副作用的构造函数。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ALLOWED_CONSTRUCTORS = new Map<string, new (...args: any[]) => any>([["URL", URL]]);

/**
 * 每种计算类型允许使用的属性和方法。
 * 将构造函数名称映射到允许使用的属性或方法名称集合。
 */
const ALLOWED_COMPUTED_PROPERTIES = new Map<string, Set<string>>([
  ["URL", new Set(["searchParams"])],
  ["URLSearchParams", new Set(["toString"])],
]);

/**
 * 计算表达式中允许使用的二元运算符。
 */
const ALLOWED_BINARY_OPERATORS = new Set(["+"]);

/**
 * 应自动记录返回值的 getter 方法。
 * 这些只读方法返回数据且没有副作用。
 */
const GETTER_METHODS = new Set([
  // 浏览器 getter
  "version",
  "isConnected",
  // 上下文 getter
  "cookies",
  "storageState",
  // 页面 getter
  "title",
  "url",
  "content",
  // 定位器 getter
  "textContent",
  "innerText",
  "innerHTML",
  "getAttribute",
  "inputValue",
  "count",
  "isVisible",
  "isEnabled",
  "isChecked",
]);

// =============================================================================
// AST 节点类型（来自 acorn）
// =============================================================================

interface AcornLiteral extends Node {
  type: "Literal";
  value: string | number | boolean | null | RegExp;
  regex?: { pattern: string; flags: string };
}

interface AcornIdentifier extends Node {
  type: "Identifier";
  name: string;
}

interface AcornArrayExpression extends Node {
  type: "ArrayExpression";
  elements: (Node | null)[];
}

interface AcornObjectExpression extends Node {
  type: "ObjectExpression";
  properties: AcornProperty[];
}

interface AcornProperty extends Node {
  type: "Property";
  key: AcornIdentifier | AcornLiteral;
  value: Node;
  kind: "init" | "get" | "set";
  computed: boolean;
}

interface AcornCallExpression extends Node {
  type: "CallExpression";
  callee: Node;
  arguments: Node[];
}

interface AcornMemberExpression extends Node {
  type: "MemberExpression";
  object: Node;
  property: AcornIdentifier;
  computed: boolean;
}

interface AcornExpressionStatement extends Node {
  type: "ExpressionStatement";
  expression: Node;
}

interface AcornProgram extends Node {
  type: "Program";
  body: Node[];
}

interface AcornTemplateElement extends Node {
  type: "TemplateElement";
  value: {
    raw: string;
    cooked: string | null;
  };
  tail: boolean;
}

interface AcornTemplateLiteral extends Node {
  type: "TemplateLiteral";
  quasis: AcornTemplateElement[];
  expressions: Node[];
}

interface AcornVariableDeclaration extends Node {
  type: "VariableDeclaration";
  declarations: AcornVariableDeclarator[];
  kind: "var" | "let" | "const";
}

interface AcornVariableDeclarator extends Node {
  type: "VariableDeclarator";
  id: Node;
  init: Node | null;
}

interface AcornAwaitExpression extends Node {
  type: "AwaitExpression";
  argument: Node;
}

interface AcornNewExpression extends Node {
  type: "NewExpression";
  callee: Node;
  arguments: Node[];
}

interface AcornBinaryExpression extends Node {
  type: "BinaryExpression";
  operator: string;
  left: Node;
  right: Node;
}

// =============================================================================
// 步骤类型
// =============================================================================

interface ParsedStep {
  method: string;
  args: unknown[];
}

interface ParsedLocatorChain {
  type: "locator";
  steps: ParsedStep[];
}

interface ParsedPageMethodChain {
  type: "pageMethod";
  method: string;
  args: unknown[];
}

interface ParsedKeyboardChain {
  type: "keyboard";
  method: string;
  args: unknown[];
}

interface ParsedMouseChain {
  type: "mouse";
  method: string;
  args: unknown[];
}

interface ParsedContextChain {
  type: "context";
  method: string;
  args: unknown[];
}

interface ParsedBrowserChain {
  type: "browser";
  method: string;
  args: unknown[];
}

interface ParsedConsoleChain {
  type: "console";
  method: string; // log, warn, error, info, debug
  args: unknown[];
}

interface ParsedExpectChain {
  type: "expect";
  locatorSteps: ParsedStep[]; // expect() 内部的定位器链
  assertionMethod: string;
  assertionArgs: unknown[];
  negated: boolean; // true if .not is used
}

interface ParsedExpectValueChain {
  type: "expectValue";
  variableName: string; // 要断言的变量名
  propertyPath: string[]; // Property path like ["url"] for data.url
  assertionMethod: string;
  assertionArgs: unknown[];
  negated: boolean;
}

interface ParsedExpectLiteralChain {
  type: "expectLiteral";
  literalValue: unknown; // 要断言的字面量（字符串、数字、布尔值等）
  assertionMethod: string;
  assertionArgs: unknown[];
  negated: boolean;
}

interface ParsedFetchChain {
  type: "fetch";
  url: string;
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  };
}

interface ParsedResponseMethodChain {
  type: "responseMethod";
  variableName: string;
  method: string;
  args: unknown[];
}

interface ParsedVariableDeclaration {
  type: "variableDeclaration";
  name: string;
  value: ParsedChain; // 正在赋值的表达式
}

type ParsedChain =
  | ParsedLocatorChain
  | ParsedPageMethodChain
  | ParsedKeyboardChain
  | ParsedMouseChain
  | ParsedContextChain
  | ParsedBrowserChain
  | ParsedConsoleChain
  | ParsedExpectChain
  | ParsedExpectValueChain
  | ParsedExpectLiteralChain
  | ParsedFetchChain
  | ParsedResponseMethodChain
  | ParsedVariableDeclaration;

// =============================================================================
// 计算表达式类型
// =============================================================================

interface ParsedLiteralExpression {
  kind: "literal";
  value: unknown;
}

interface ParsedVariableRefExpression {
  kind: "variableRef";
  variableName: string;
  propertyPath: string[];
}

interface ParsedNewExpression {
  kind: "newExpression";
  constructorName: string;
  args: ParsedSafeExpression[];
}

interface ParsedPropertyAccessExpression {
  kind: "propertyAccess";
  object: ParsedSafeExpression;
  property: string;
}

interface ParsedMethodCallExpression {
  kind: "methodCall";
  object: ParsedSafeExpression;
  method: string;
  args: ParsedSafeExpression[];
}

interface ParsedBinaryExpressionNode {
  kind: "binaryExpression";
  operator: string;
  left: ParsedSafeExpression;
  right: ParsedSafeExpression;
}

type ParsedSafeExpression =
  | ParsedLiteralExpression
  | ParsedVariableRefExpression
  | ParsedNewExpression
  | ParsedPropertyAccessExpression
  | ParsedMethodCallExpression
  | ParsedBinaryExpressionNode;

// =============================================================================
// 断言辅助函数
// =============================================================================

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`[SecureScriptRunner] ${message}`);
  }
}

// =============================================================================
// fetch 的 URL 验证
// =============================================================================

/**
 * 检查主机名是否被阻止（localhost、回环地址或私有 IP）。
 */
function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(lower)) return true;
  // 阻止 127.x.x.x 网段
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  // 阻止私有 IP 网段
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  return false;
}

/**
 * 验证 fetch 请求使用的 URL。
 * 仅允许 http/https，并阻止 localhost 和私有 IP。
 */
function validateFetchUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`[SecureScriptRunner] Invalid URL: "${url}"`);
  }

  // 仅允许 http 和 https
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `[SecureScriptRunner] URL must use http or https protocol, got: ${parsed.protocol}`,
    );
  }

  // 阻止 localhost 和私有 IP
  if (isBlockedHost(parsed.hostname)) {
    throw new Error(`[SecureScriptRunner] Blocked URL: cannot fetch from ${parsed.hostname}`);
  }
}

/**
 * 验证 URL 主机名不会解析到被阻止的 IP 地址。
 * 防止 DNS 重绑定攻击：域名首次通过主机名验证，
 * 但连接时解析到私有或回环 IP。
 */
async function validateFetchUrlResolution(url: string): Promise<void> {
  const parsed = new URL(url);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, ""); // strip IPv6 brackets

  // 主机名已经是 IP 字面量时跳过（isBlockedHost 已检查）
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) || hostname.includes(":")) {
    return;
  }

  try {
    const { address } = await lookup(hostname);
    if (isBlockedHost(address)) {
      throw new Error(
        `[SecureScriptRunner] DNS rebinding blocked: ${hostname} resolves to ${address}`,
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("DNS rebinding blocked")) {
      throw err;
    }
    // DNS 解析失败，交由 fetch 自然处理
  }
}

/**
 * 验证 fetch 的 options 对象。
 */
function validateFetchOptions(options: unknown): void {
  if (options === undefined || options === null) return;

  assert(typeof options === "object" && !Array.isArray(options), "fetch options must be an object");

  const opts = options as Record<string, unknown>;

  // 验证方法
  if (opts.method !== undefined) {
    assert(typeof opts.method === "string", "method must be a string");
    const method = opts.method.toUpperCase();
    assert(
      ALLOWED_FETCH_METHODS.has(method),
      `Invalid method: ${opts.method}. Allowed: ${[...ALLOWED_FETCH_METHODS].join(", ")}`,
    );
  }

  // 验证请求头
  if (opts.headers !== undefined) {
    assert(
      typeof opts.headers === "object" && !Array.isArray(opts.headers),
      "headers must be an object",
    );
    for (const [key, value] of Object.entries(opts.headers as Record<string, unknown>)) {
      assert(typeof value === "string", `header "${key}" value must be a string`);
    }
  }

  // 验证请求体（字符串形式的 JSON，或将对象自动序列化）
  if (opts.body !== undefined) {
    assert(
      typeof opts.body === "string" || (typeof opts.body === "object" && opts.body !== null),
      "body must be a string or object",
    );
  }
}

// =============================================================================
// AST NODE TO STRING (for error messages)
// =============================================================================

/**
 * 将 AST 节点转换为易读字符串，以生成错误消息。
 * 便于用户理解是哪段代码导致错误。
 */
function nodeToString(node: Node): string {
  switch (node.type) {
    case "Identifier":
      return (node as AcornIdentifier).name;

    case "MemberExpression": {
      const member = node as AcornMemberExpression;
      const obj = nodeToString(member.object);
      const prop =
        member.property.type === "Identifier"
          ? (member.property as AcornIdentifier).name
          : nodeToString(member.property);
      return member.computed ? `${obj}[${prop}]` : `${obj}.${prop}`;
    }

    case "CallExpression": {
      const call = node as AcornCallExpression;
      const callee = nodeToString(call.callee);
      return `${callee}(...)`;
    }

    case "NewExpression": {
      const newExpr = node as AcornNewExpression;
      const callee = nodeToString(newExpr.callee);
      return `new ${callee}(...)`;
    }

    case "Literal": {
      const literal = node as AcornLiteral;
      if (literal.regex) {
        return `/${literal.regex.pattern}/${literal.regex.flags}`;
      }
      return JSON.stringify(literal.value);
    }

    case "ArrayExpression":
      return "[...]";

    case "ObjectExpression":
      return "{...}";

    case "ArrowFunctionExpression":
    case "FunctionExpression":
      return "() => {...}";

    case "TemplateLiteral":
      return "`...`";

    case "UnaryExpression": {
      const unary = node as Node & { operator: string; argument: Node };
      return `${unary.operator}${nodeToString(unary.argument)}`;
    }

    case "BinaryExpression": {
      const binary = node as Node & {
        operator: string;
        left: Node;
        right: Node;
      };
      return `${nodeToString(binary.left)} ${binary.operator} ${nodeToString(binary.right)}`;
    }

    default:
      return `[${node.type}]`;
  }
}

// =============================================================================
// 安全字面量求值
// =============================================================================

/**
 * 仅允许类似 JSON 的字面量（字符串、数字、布尔值、null、正则、数组、对象）。
 * 不允许标识符、函数调用、带表达式的模板字面量等。
 */
function evalSafeLiteral(node: Node): unknown {
  switch (node.type) {
    case "Literal": {
      const literal = node as AcornLiteral;
      // acorn 使用 Literal 表示字符串、数字、布尔值和 null，正则信息放在 node.regex
      if (literal.regex) {
        return new RegExp(literal.regex.pattern, literal.regex.flags);
      }
      return literal.value;
    }
    case "ArrayExpression": {
      const arr = node as AcornArrayExpression;
      return arr.elements.map((el) => {
        assert(el !== null, "Sparse arrays are not allowed");
        return evalSafeLiteral(el);
      });
    }
    case "ObjectExpression": {
      const obj = node as AcornObjectExpression;
      const out: Record<string, unknown> = {};
      for (const prop of obj.properties) {
        assert(prop.type === "Property", "Only plain object properties allowed");
        assert(prop.kind === "init", "Only init properties allowed");
        assert(prop.computed === false, "Computed keys not allowed");

        let key: string | null = null;
        if (prop.key.type === "Identifier") {
          key = (prop.key as AcornIdentifier).name;
        } else if (prop.key.type === "Literal") {
          const keyValue = (prop.key as AcornLiteral).value;
          if (typeof keyValue === "string") {
            key = keyValue;
          }
        }
        assert(typeof key === "string", "Object keys must be string or identifier");
        out[key] = evalSafeLiteral(prop.value);
      }
      return out;
    }
    case "UnaryExpression": {
      // 处理负数（例如 -1）
      const unary = node as Node & {
        operator: string;
        argument: Node;
      };
      if (unary.operator === "-" && unary.argument.type === "Literal") {
        const literal = unary.argument as AcornLiteral;
        if (typeof literal.value === "number") {
          return -literal.value;
        }
      }
      throw new Error(
        `Unsupported unary expression: "${nodeToString(node)}". Only negative numbers like -1 are allowed.`,
      );
    }
    case "TemplateLiteral": {
      // 处理不包含表达式的简单模板字面量（例如 `hello`）
      const template = node as AcornTemplateLiteral;
      if (template.expressions.length > 0) {
        throw new Error(
          `Template literals with expressions are not allowed: "${nodeToString(node)}". Use regular string literals instead.`,
        );
      }
      // 拼接所有 quasi 值（简单模板通常只有一个）
      return template.quasis.map((q) => q.value.cooked ?? q.value.raw).join("");
    }
    default:
      throw new Error(
        `Unsupported argument: "${nodeToString(node)}" (${node.type}). Only literals, arrays, and objects are allowed.`,
      );
  }
}

/**
 * 检查节点是否为可安全求值的字面量。
 * 包括 Literal、ArrayExpression、ObjectExpression、
 * 不含表达式的 TemplateLiteral，以及负数所用的 UnaryExpression（如 -1）。
 */
function isLiteralNode(node: Node): boolean {
  switch (node.type) {
    case "Literal":
      return true;
    case "ArrayExpression": {
      const arr = node as AcornArrayExpression;
      return arr.elements.every((el) => el !== null && isLiteralNode(el));
    }
    case "ObjectExpression": {
      const obj = node as AcornObjectExpression;
      return obj.properties.every(
        (prop) =>
          prop.type === "Property" &&
          prop.kind === "init" &&
          !prop.computed &&
          isLiteralNode(prop.value),
      );
    }
    case "TemplateLiteral": {
      const template = node as AcornTemplateLiteral;
      return template.expressions.length === 0;
    }
    case "UnaryExpression": {
      const unary = node as Node & { operator: string; argument: Node };
      return unary.operator === "-" && unary.argument.type === "Literal";
    }
    default:
      return false;
  }
}

/**
 * 将节点求值为安全值，除字面量外也允许变量引用。
 * 用于允许变量的方法参数（例如 page.goto(data.result)）。
 */
function evalSafeValue(node: Node, variables?: Map<string, unknown>): unknown {
  if (variables) {
    const chain = tryParseValueChain(node, variables);
    if (chain) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let value: any = variables.get(chain.variableName);
      for (const prop of chain.propertyPath) {
        if (value === null || value === undefined) {
          throw new Error(
            `Cannot read property "${prop}" of ${value} on variable "${chain.variableName}"`,
          );
        }
        value = value[prop];
      }
      return value;
    }

    // 尝试计算表达式（例如 "prefix" + variable、new URL(...)）
    const computed = parseSafeExpression(node, variables);
    if (computed && computed.kind !== "literal") {
      return evalSafeExpression(computed, variables);
    }
  }
  return evalSafeLiteral(node);
}

// =============================================================================
// 计算表达式解析与求值
// =============================================================================

const BLOCKED_PROPERTIES = new Set(["constructor", "__proto__", "prototype"]);

/**
 * 将 AST 节点解析为安全的计算表达式树。
 * 如果节点不匹配任何计算表达式模式，则返回 null，
 * 并回退到现有的 parseAllowedChain。
 */
function parseSafeExpression(
  node: Node,
  variables?: Map<string, unknown>,
): ParsedSafeExpression | null {
  // 字面量
  if (isLiteralNode(node)) {
    return { kind: "literal", value: evalSafeLiteral(node) };
  }

  // 变量引用（已知变量的标识符和成员表达式）
  if (variables) {
    const chain = tryParseValueChain(node, variables);
    if (chain) {
      return {
        kind: "variableRef",
        variableName: chain.variableName,
        propertyPath: chain.propertyPath,
      };
    }
  }

  // new Constructor(args)——例如 new URL(expr)
  if (node.type === "NewExpression") {
    const newExpr = node as AcornNewExpression;
    if (newExpr.callee.type !== "Identifier") return null;
    const ctorName = (newExpr.callee as AcornIdentifier).name;
    if (!ALLOWED_CONSTRUCTORS.has(ctorName)) return null;

    const args: ParsedSafeExpression[] = [];
    for (const arg of newExpr.arguments) {
      const parsed = parseSafeExpression(arg, variables);
      if (!parsed) return null;
      args.push(parsed);
    }
    return { kind: "newExpression", constructorName: ctorName, args };
  }

  // 方法调用：expr.method(args)——例如 searchParams.toString()
  if (node.type === "CallExpression") {
    const call = node as AcornCallExpression;
    if (call.callee.type === "MemberExpression") {
      const member = call.callee as AcornMemberExpression;
      if (member.computed) return null;
      if (member.property.type !== "Identifier") return null;
      const methodName = (member.property as AcornIdentifier).name;
      if (BLOCKED_PROPERTIES.has(methodName)) return null;

      // 如果对象是持有 Response 的变量，则交由
      // parseAllowedChain → executeChain 处理，以便正确等待
      // .json() / .text() 等异步方法。
      if (
        member.object.type === "Identifier" &&
        variables?.has((member.object as AcornIdentifier).name) &&
        variables.get((member.object as AcornIdentifier).name) instanceof Response
      ) {
        return null;
      }

      const objExpr = parseSafeExpression(member.object, variables);
      if (!objExpr) return null;

      const args: ParsedSafeExpression[] = [];
      for (const arg of call.arguments) {
        const parsed = parseSafeExpression(arg, variables);
        if (!parsed) return null;
        args.push(parsed);
      }
      return { kind: "methodCall", object: objExpr, method: methodName, args };
    }
    return null;
  }

  // 属性访问：expr.prop——例如 url.searchParams
  if (node.type === "MemberExpression") {
    const member = node as AcornMemberExpression;
    if (member.computed) return null;
    if (member.property.type !== "Identifier") return null;
    const propName = (member.property as AcornIdentifier).name;
    if (BLOCKED_PROPERTIES.has(propName)) return null;

    const objExpr = parseSafeExpression(member.object, variables);
    if (!objExpr) return null;
    return { kind: "propertyAccess", object: objExpr, property: propName };
  }

  // 二元表达式：left + right
  if (node.type === "BinaryExpression") {
    const bin = node as AcornBinaryExpression;
    if (!ALLOWED_BINARY_OPERATORS.has(bin.operator)) return null;

    const left = parseSafeExpression(bin.left, variables);
    if (!left) return null;
    const right = parseSafeExpression(bin.right, variables);
    if (!right) return null;
    return { kind: "binaryExpression", operator: bin.operator, left, right };
  }

  return null;
}

/**
 * 验证计算值上的属性或方法访问是否允许。
 * 在运行时强制执行类型特定的白名单。
 */
function validateComputedAccess(obj: unknown, propOrMethod: string): void {
  if (BLOCKED_PROPERTIES.has(propOrMethod)) {
    throw new Error(
      `[SecureScriptRunner] Access to "${propOrMethod}" is blocked on computed values`,
    );
  }

  if (obj instanceof URL) {
    const allowed = ALLOWED_COMPUTED_PROPERTIES.get("URL");
    if (!allowed || !allowed.has(propOrMethod)) {
      throw new Error(
        `[SecureScriptRunner] Property/method "${propOrMethod}" is not allowed on URL objects. Allowed: ${[...(allowed ?? [])].join(", ")}`,
      );
    }
    return;
  }

  if (obj instanceof URLSearchParams) {
    const allowed = ALLOWED_COMPUTED_PROPERTIES.get("URLSearchParams");
    if (!allowed || !allowed.has(propOrMethod)) {
      throw new Error(
        `[SecureScriptRunner] Property/method "${propOrMethod}" is not allowed on URLSearchParams objects. Allowed: ${[...(allowed ?? [])].join(", ")}`,
      );
    }
    return;
  }

  // 允许访问普通对象的属性（例如 JSON 响应数据）
  if (
    obj !== null &&
    obj !== undefined &&
    typeof obj === "object" &&
    Object.getPrototypeOf(obj) === Object.prototype
  ) {
    return;
  }

  throw new Error(
    `[SecureScriptRunner] Computed property/method access is not allowed on objects of this type`,
  );
}

/**
 * 在运行时对已解析的安全表达式树进行求值。
 */
function evalSafeExpression(expr: ParsedSafeExpression, variables: Map<string, unknown>): unknown {
  switch (expr.kind) {
    case "literal":
      return expr.value;

    case "variableRef": {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let value: any = variables.get(expr.variableName);
      if (value === undefined && !variables.has(expr.variableName)) {
        throw new Error(`[SecureScriptRunner] Variable "${expr.variableName}" is not defined`);
      }
      for (const prop of expr.propertyPath) {
        if (value === null || value === undefined) {
          throw new Error(
            `[SecureScriptRunner] Cannot read property "${prop}" of ${value} on variable "${expr.variableName}"`,
          );
        }
        value = value[prop];
      }
      return value;
    }

    case "newExpression": {
      const Ctor = ALLOWED_CONSTRUCTORS.get(expr.constructorName);
      if (!Ctor) {
        throw new Error(
          `[SecureScriptRunner] Constructor "${expr.constructorName}" is not allowed`,
        );
      }
      const args = expr.args.map((a) => evalSafeExpression(a, variables));
      return new Ctor(...args);
    }

    case "propertyAccess": {
      const obj = evalSafeExpression(expr.object, variables);
      validateComputedAccess(obj, expr.property);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (obj as any)[expr.property];
    }

    case "methodCall": {
      const obj = evalSafeExpression(expr.object, variables);
      validateComputedAccess(obj, expr.method);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fn = (obj as any)[expr.method];
      if (typeof fn !== "function") {
        throw new Error(`[SecureScriptRunner] "${expr.method}" is not a function`);
      }
      const args = expr.args.map((a) => evalSafeExpression(a, variables));
      return fn.call(obj, ...args);
    }

    case "binaryExpression": {
      const left = evalSafeExpression(expr.left, variables);
      const right = evalSafeExpression(expr.right, variables);
      if (expr.operator === "+") {
        if (typeof left !== "string" && typeof right !== "string") {
          throw new Error(
            `[SecureScriptRunner] The "+" operator requires at least one string operand`,
          );
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (left as any) + (right as any);
      }
      throw new Error(`[SecureScriptRunner] Operator "${expr.operator}" is not allowed`);
    }

    default: {
      const _exhaustive: never = expr;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      throw new Error(`[SecureScriptRunner] Unknown expression kind: ${(_exhaustive as any).kind}`);
    }
  }
}

// =============================================================================
// 链式解析
// =============================================================================

/**
 * 从 page 开始解析定位器链，例如 "page.getByRole(...).first()"。
 * 返回解析后的步骤。
 */
function parseLocatorChain(node: Node): ParsedStep[] {
  const steps: ParsedStep[] = [];
  let current: Node | null = node;

  while (current && current.type === "CallExpression") {
    const call = current as AcornCallExpression;
    const callee = call.callee;

    if (callee.type !== "MemberExpression") {
      break; // Not a method call, stop
    }

    const member = callee as AcornMemberExpression;
    assert(member.computed === false, "Computed property access is not allowed");

    const prop = member.property;
    assert(prop.type === "Identifier", "Method name must be an identifier");
    const method = (prop as AcornIdentifier).name;

    // 参数必须是安全字面量
    const args = call.arguments.map((a) => evalSafeLiteral(a));

    steps.push({ method, args });

    // Move inward: next is the object you're calling the method on
    current = member.object;
  }

  // Now current should be Identifier("page")
  assert(current !== null && current.type === "Identifier", "Locator chain must start from `page`");
  assert(
    (current as AcornIdentifier).name === "page",
    `Locator chain must start from 'page', got '${(current as AcornIdentifier).name}'`,
  );

  // We collected from outermost to innermost; reverse to execute in order
  steps.reverse();

  return steps;
}

/**
 * Check if a node is an identifier with a specific name
 */
function isIdentifier(node: Node, name: string): boolean {
  return node.type === "Identifier" && (node as AcornIdentifier).name === name;
}

/**
 * Check if a node is a member expression like `page.keyboard` or `page.mouse`
 */
function isPageSubObject(node: Node, subObject: string): node is AcornMemberExpression {
  if (node.type !== "MemberExpression") return false;
  const member = node as AcornMemberExpression;
  return isIdentifier(member.object, "page") && isIdentifier(member.property as Node, subObject);
}

/**
 * Parse "page.getByRole(...).click()", "page.goto(...)", "page.keyboard.press(...)",
 * "fetch(...)", "variable.json()", or "expect(page.getByRole(...)).toContainText(...)"
 * Returns the appropriate ParsedChain type.
 */
function parseAllowedChain(exprNode: Node, variables?: Map<string, unknown>): ParsedChain {
  // Expression must be a call at the top-level (so you can actually do something)
  assert(exprNode.type === "CallExpression", "Top-level must be a function call");

  const topCall = exprNode as AcornCallExpression;

  // 检查 expect() 模式（包括否定断言和值断言）
  const expectResult = tryParseExpectChain(topCall, variables);
  if (expectResult) return expectResult;

  // 检查 page.keyboard.xxx() 模式
  const keyboardResult = tryParseKeyboardChain(topCall);
  if (keyboardResult) return keyboardResult;

  // 检查 page.mouse.xxx() 模式
  const mouseResult = tryParseMouseChain(topCall);
  if (mouseResult) return mouseResult;

  // 检查 page.method() 模式（goto、reload 等页面级方法）
  const pageMethodResult = tryParsePageMethodChain(topCall, variables);
  if (pageMethodResult) return pageMethodResult;

  // 检查 context.xxx() 模式
  const contextResult = tryParseContextChain(topCall);
  if (contextResult) return contextResult;

  // 检查 browser.xxx() 模式
  const browserResult = tryParseBrowserChain(topCall);
  if (browserResult) return browserResult;

  // 检查 console.xxx() 模式
  const consoleResult = tryParseConsoleChain(topCall, variables);
  if (consoleResult) return consoleResult;

  // 检查 fetch() 模式
  const fetchResult = tryParseFetchChain(topCall);
  if (fetchResult) return fetchResult;

  // 检查响应方法模式（variable.json()、variable.text()）
  if (variables) {
    const responseMethodResult = tryParseResponseMethodChain(topCall, variables);
    if (responseMethodResult) return responseMethodResult;
  }

  // Default: parse as locator chain (page.getByRole().click())
  const steps = parseLocatorChain(exprNode);
  validateLocatorChainSteps(steps);

  return {
    type: "locator",
    steps,
  };
}

/**
 * Try to parse an expect() chain, including negated assertions.
 * Patterns:
 *   - expect(locator).toBeVisible()
 *   - expect(locator).not.toBeVisible()
 *   - expect(variable).toBe(value)
 *   - expect(variable.property).toBe(value)
 */
function tryParseExpectChain(
  topCall: AcornCallExpression,
  variables?: Map<string, unknown>,
): ParsedExpectChain | ParsedExpectValueChain | ParsedExpectLiteralChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const topMember = topCall.callee as AcornMemberExpression;
  let expectCall: AcornCallExpression | null = null;
  let assertionMethod: string = "";
  let negated = false;

  // 检查否定模式：expect(locator).not.toBeVisible()
  // Structure: CallExpr { callee: MemberExpr { object: MemberExpr { object: CallExpr(expect), property: "not" }, property: "toBeVisible" } }
  if (
    topMember.object.type === "MemberExpression" &&
    isIdentifier((topMember.object as AcornMemberExpression).property as Node, "not")
  ) {
    const notMember = topMember.object as AcornMemberExpression;
    if (
      notMember.object.type === "CallExpression" &&
      (notMember.object as AcornCallExpression).callee.type === "Identifier" &&
      isIdentifier((notMember.object as AcornCallExpression).callee, "expect")
    ) {
      expectCall = notMember.object as AcornCallExpression;
      negated = true;
      assert(topMember.property.type === "Identifier", "Assertion method must be an identifier");
      assertionMethod = (topMember.property as AcornIdentifier).name;
    }
  }

  // 检查常规模式：expect(locator).toBeVisible()
  if (
    !expectCall &&
    topMember.object.type === "CallExpression" &&
    (topMember.object as AcornCallExpression).callee.type === "Identifier" &&
    isIdentifier((topMember.object as AcornCallExpression).callee, "expect")
  ) {
    expectCall = topMember.object as AcornCallExpression;
    assert(topMember.property.type === "Identifier", "Assertion method must be an identifier");
    assertionMethod = (topMember.property as AcornIdentifier).name;
  }

  if (!expectCall) return null;

  // 验证断言方法
  assert(
    ALLOWED_EXPECT_ASSERTION_METHODS.has(assertionMethod!),
    `Disallowed assertion method: ${assertionMethod}. Allowed: ${[...ALLOWED_EXPECT_ASSERTION_METHODS].join(", ")}`,
  );

  // 获取断言参数
  const assertionArgs = topCall.arguments.map((a) => evalSafeLiteral(a));

  // 解析 expect() 内的参数
  assert(expectCall.arguments.length === 1, "expect() must have exactly one argument");
  const expectArg = expectCall.arguments[0];

  // 检查参数是否为变量引用（可能带属性访问）
  // e.g., expect(data) or expect(data.url) or expect(response.status)
  const valueChain = tryParseValueChain(expectArg, variables);
  if (valueChain) {
    return {
      type: "expectValue",
      variableName: valueChain.variableName,
      propertyPath: valueChain.propertyPath,
      assertionMethod: assertionMethod!,
      assertionArgs,
      negated,
    };
  }

  // 检查参数是否为字面量（字符串、数字、布尔值等）
  // e.g., expect("some string").toBe("expected") or expect(42).toBe(42)
  if (isLiteralNode(expectArg)) {
    const literalValue = evalSafeLiteral(expectArg);
    return {
      type: "expectLiteral",
      literalValue,
      assertionMethod: assertionMethod!,
      assertionArgs,
      negated,
    };
  }

  // 否则尝试将其解析为定位器链（page.getByRole() 等）
  const locatorSteps = parseLocatorChain(expectArg);
  validateLocatorSteps(locatorSteps);

  return {
    type: "expect",
    locatorSteps,
    assertionMethod: assertionMethod!,
    assertionArgs,
    negated,
  };
}

/**
 * Try to parse a value chain like `data` or `data.url` or `data.nested.property`
 * Returns the variable name and property path if it's a valid variable reference.
 */
function tryParseValueChain(
  node: Node,
  variables?: Map<string, unknown>,
): { variableName: string; propertyPath: string[] } | null {
  // Simple identifier: expect(data)
  if (node.type === "Identifier") {
    const name = (node as AcornIdentifier).name;
    // 仅匹配已知变量（不包括 page、context 等）
    if (variables && variables.has(name)) {
      return { variableName: name, propertyPath: [] };
    }
    return null;
  }

  // Member expression: expect(data.url) or expect(data.nested.property)
  if (node.type === "MemberExpression") {
    const propertyPath: string[] = [];

    // Walk up the member chain to get all properties
    let current: Node = node;
    while (current.type === "MemberExpression") {
      const mem = current as AcornMemberExpression;
      assert(mem.property.type === "Identifier", "Property access must be an identifier");
      assert(!mem.computed, "Computed property access not allowed");
      propertyPath.unshift((mem.property as AcornIdentifier).name);
      current = mem.object;
    }

    // 基础节点应为标识符（变量名）
    if (current.type === "Identifier") {
      const name = (current as AcornIdentifier).name;
      // 仅匹配已知变量
      if (variables && variables.has(name)) {
        return { variableName: name, propertyPath };
      }
    }
  }

  return null;
}

/**
 * Try to parse page.keyboard.xxx() pattern
 */
function tryParseKeyboardChain(topCall: AcornCallExpression): ParsedKeyboardChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const member = topCall.callee as AcornMemberExpression;
  if (!isPageSubObject(member.object, "keyboard")) return null;

  assert(member.property.type === "Identifier", "Keyboard method must be an identifier");
  const method = (member.property as AcornIdentifier).name;

  assert(
    ALLOWED_KEYBOARD_METHODS.has(method),
    `Disallowed keyboard method: ${method}. Allowed: ${[...ALLOWED_KEYBOARD_METHODS].join(", ")}`,
  );

  const args = topCall.arguments.map((a) => evalSafeLiteral(a));

  return {
    type: "keyboard",
    method,
    args,
  };
}

/**
 * Try to parse page.mouse.xxx() pattern
 */
function tryParseMouseChain(topCall: AcornCallExpression): ParsedMouseChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const member = topCall.callee as AcornMemberExpression;
  if (!isPageSubObject(member.object, "mouse")) return null;

  assert(member.property.type === "Identifier", "Mouse method must be an identifier");
  const method = (member.property as AcornIdentifier).name;

  assert(
    ALLOWED_MOUSE_METHODS.has(method),
    `Disallowed mouse method: ${method}. Allowed: ${[...ALLOWED_MOUSE_METHODS].join(", ")}`,
  );

  const args = topCall.arguments.map((a) => evalSafeLiteral(a));

  return {
    type: "mouse",
    method,
    args,
  };
}

/**
 * Try to parse page.method() pattern (page-level methods like goto, reload)
 */
function tryParsePageMethodChain(
  topCall: AcornCallExpression,
  variables?: Map<string, unknown>,
): ParsedPageMethodChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const member = topCall.callee as AcornMemberExpression;

  // 检查是否为 page.methodName()，且方法名在 ALLOWED_PAGE_METHODS 中
  if (!isIdentifier(member.object, "page")) return null;

  assert(member.property.type === "Identifier", "Page method must be an identifier");
  const method = (member.property as AcornIdentifier).name;

  // 仅匹配页面级方法，不匹配定位器起始方法
  if (!ALLOWED_PAGE_METHODS.has(method)) return null;

  const args = topCall.arguments.map((a) => evalSafeValue(a, variables));

  return {
    type: "pageMethod",
    method,
    args,
  };
}

/**
 * Try to parse context.xxx() pattern
 * Executed as page.context().xxx() internally
 */
function tryParseContextChain(topCall: AcornCallExpression): ParsedContextChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const member = topCall.callee as AcornMemberExpression;

  // 检查是否为 context.methodName()
  if (!isIdentifier(member.object, "context")) return null;

  assert(member.property.type === "Identifier", "Context method must be an identifier");
  const method = (member.property as AcornIdentifier).name;

  assert(
    ALLOWED_CONTEXT_METHODS.has(method),
    `Disallowed context method: ${method}. Allowed: ${[...ALLOWED_CONTEXT_METHODS].join(", ")}`,
  );

  const args = topCall.arguments.map((a) => evalSafeLiteral(a));

  return {
    type: "context",
    method,
    args,
  };
}

/**
 * Try to parse browser.xxx() pattern
 * Executed as page.context().browser()?.xxx() internally
 */
function tryParseBrowserChain(topCall: AcornCallExpression): ParsedBrowserChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const member = topCall.callee as AcornMemberExpression;

  // 检查是否为 browser.methodName()
  if (!isIdentifier(member.object, "browser")) return null;

  assert(member.property.type === "Identifier", "Browser method must be an identifier");
  const method = (member.property as AcornIdentifier).name;

  assert(
    ALLOWED_BROWSER_METHODS.has(method),
    `Disallowed browser method: ${method}. Allowed: ${[...ALLOWED_BROWSER_METHODS].join(", ")}`,
  );

  const args = topCall.arguments.map((a) => evalSafeLiteral(a));

  return {
    type: "browser",
    method,
    args,
  };
}

/**
 * Try to parse console.xxx() pattern
 * Supports console.log, console.warn, console.error, console.info, console.debug
 */
function tryParseConsoleChain(
  topCall: AcornCallExpression,
  variables?: Map<string, unknown>,
): ParsedConsoleChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const member = topCall.callee as AcornMemberExpression;

  // 检查是否为 console.methodName()
  if (!isIdentifier(member.object, "console")) return null;

  assert(member.property.type === "Identifier", "Console method must be an identifier");
  const method = (member.property as AcornIdentifier).name;

  assert(
    ALLOWED_CONSOLE_METHODS.has(method),
    `Disallowed console method: ${method}. Allowed: ${[...ALLOWED_CONSOLE_METHODS].join(", ")}`,
  );

  // Arguments can be safe literals or variable references
  const args = topCall.arguments.map((a) => evalSafeValue(a, variables));

  return {
    type: "console",
    method,
    args,
  };
}

/**
 * Try to parse fetch(url, options?) pattern.
 */
function tryParseFetchChain(topCall: AcornCallExpression): ParsedFetchChain | null {
  // 检查是否为 fetch(url, options?)
  if (topCall.callee.type !== "Identifier") return null;
  if ((topCall.callee as AcornIdentifier).name !== "fetch") return null;

  assert(
    topCall.arguments.length >= 1 && topCall.arguments.length <= 2,
    "fetch() requires 1-2 arguments: fetch(url, options?)",
  );

  // 提取 URL
  const urlArg = evalSafeLiteral(topCall.arguments[0]);
  assert(typeof urlArg === "string", "fetch URL must be a string");

  // 验证 URL 安全性
  validateFetchUrl(urlArg);

  // 如存在则提取 options
  let options: ParsedFetchChain["options"];
  if (topCall.arguments.length === 2) {
    const optArg = evalSafeLiteral(topCall.arguments[1]);
    validateFetchOptions(optArg);
    options = optArg as ParsedFetchChain["options"];
  }

  return {
    type: "fetch",
    url: urlArg,
    options,
  };
}

/**
 * Try to parse response method chain: variable.json(), variable.text(), etc.
 */
function tryParseResponseMethodChain(
  topCall: AcornCallExpression,
  variables: Map<string, unknown>,
): ParsedResponseMethodChain | null {
  if (topCall.callee.type !== "MemberExpression") return null;

  const member = topCall.callee as AcornMemberExpression;

  // 检查对象是否为变量标识符
  if (member.object.type !== "Identifier") return null;
  const varName = (member.object as AcornIdentifier).name;

  // Variable must exist (will be checked at runtime for Response type)
  if (!variables.has(varName)) return null;

  assert(member.property.type === "Identifier", "Response method must be an identifier");
  const method = (member.property as AcornIdentifier).name;

  assert(
    ALLOWED_RESPONSE_METHODS.has(method),
    `Disallowed response method: ${method}. Allowed: ${[...ALLOWED_RESPONSE_METHODS].join(", ")}`,
  );

  const args = topCall.arguments.map((a) => evalSafeLiteral(a));

  return {
    type: "responseMethod",
    variableName: varName,
    method,
    args,
  };
}

/**
 * Validate locator steps (used inside expect - no actions allowed).
 */
function validateLocatorSteps(steps: ParsedStep[]): void {
  assert(steps.length >= 1, "Empty locator chain");
  assert(
    ALLOWED_START_METHODS.has(steps[0].method),
    `First call must be one of: ${[...ALLOWED_START_METHODS].join(", ")}. Got: ${steps[0].method}`,
  );

  // All steps must be start methods or chain methods (no actions in expect locators)
  for (let i = 0; i < steps.length; i++) {
    const m = steps[i].method;
    if (i === 0) continue; // start method already validated

    const isChain = ALLOWED_LOCATOR_CHAIN_METHODS.has(m);
    const isStart = ALLOWED_START_METHODS.has(m); // For nested locators
    assert(
      isChain || isStart,
      `Disallowed method in locator chain: ${m}. Allowed: ${[...ALLOWED_LOCATOR_CHAIN_METHODS].join(", ")}`,
    );
  }
}

/**
 * Validate locator chain steps (actions allowed at the end).
 */
function validateLocatorChainSteps(steps: ParsedStep[]): void {
  assert(steps.length >= 1, "Empty chain");
  assert(
    ALLOWED_START_METHODS.has(steps[0].method),
    `First call must be one of: ${[...ALLOWED_START_METHODS].join(", ")}. Got: ${steps[0].method}`,
  );

  // 验证每个步骤都在白名单中
  for (let i = 0; i < steps.length; i++) {
    const m = steps[i].method;
    if (i === 0) continue; // start method already validated

    const isChain = ALLOWED_LOCATOR_CHAIN_METHODS.has(m);
    const isAction = ALLOWED_ACTION_METHODS.has(m);
    assert(
      isChain || isAction,
      `Disallowed method: ${m}. Allowed chain methods: ${[...ALLOWED_LOCATOR_CHAIN_METHODS].join(", ")}. Allowed action methods: ${[...ALLOWED_ACTION_METHODS].join(", ")}`,
    );

    // 如果是操作，则必须位于最后一步
    if (isAction && i !== steps.length - 1) {
      assert(
        false,
        `Action method '${m}' must be the last in the chain, but found more methods after it`,
      );
    }
  }
}

// =============================================================================
// ARGUMENT VALIDATION
// =============================================================================

/**
 * Per-method argument validation for extra safety.
 */
function validateMethodArgs(method: string, args: unknown[]): void {
  switch (method) {
    case "locator":
      assert(typeof args[0] === "string", "locator(selector) requires a string selector");
      assert(args.length <= 2, "locator() accepts at most 2 arguments");
      break;

    case "getByRole":
      assert(typeof args[0] === "string", "getByRole(role) requires a string role");
      if (args[1] != null) {
        assert(
          typeof args[1] === "object" && !Array.isArray(args[1]),
          "getByRole() options must be an object",
        );
      }
      break;

    case "getByText":
    case "getByLabel":
    case "getByPlaceholder":
    case "getByAltText":
    case "getByTitle":
      assert(
        typeof args[0] === "string" || args[0] instanceof RegExp,
        `${method}() requires a string or RegExp`,
      );
      break;

    case "getByTestId":
      assert(
        typeof args[0] === "string" || args[0] instanceof RegExp,
        "getByTestId() requires a string or RegExp",
      );
      break;

    case "nth":
      assert(
        typeof args[0] === "number" && Number.isInteger(args[0]),
        "nth(index) requires an integer index",
      );
      break;

    case "fill":
    case "type":
      assert(typeof args[0] === "string", `${method}(value) requires a string value`);
      break;

    case "press":
      assert(typeof args[0] === "string", "press(key) requires a string key");
      break;

    case "selectOption":
      // Can be string, array of strings, or object
      break;

    case "frameLocator":
      assert(typeof args[0] === "string", "frameLocator(selector) requires a string selector");
      break;

    // 不需要必填参数的操作
    case "click":
    case "dblclick":
    case "check":
    case "uncheck":
    case "hover":
    case "focus":
    case "blur":
    case "clear":
    case "scrollIntoViewIfNeeded":
    case "first":
    case "last":
    case "count":
    case "isVisible":
    case "isEnabled":
    case "isChecked":
    case "textContent":
    case "innerText":
    case "innerHTML":
    case "inputValue":
      // 不传参数或使用可选参数均可
      break;

    case "filter":
    case "and":
    case "or":
      // 这些方法需要定位器选项
      break;

    case "waitFor":
    case "getAttribute":
      // 这些方法由 Playwright 自行验证
      break;

    // 页面级方法
    case "goto":
      assert(typeof args[0] === "string", "goto(url) requires a string URL");
      validateFetchUrl(args[0]); // 阻止 file://、localhost 和私有 IP
      break;

    case "waitForURL":
      assert(
        typeof args[0] === "string" || args[0] instanceof RegExp,
        "waitForURL() requires a string or RegExp",
      );
      break;

    case "waitForTimeout":
      assert(typeof args[0] === "number", "waitForTimeout(ms) requires a number");
      break;

    case "waitForSelector":
      assert(typeof args[0] === "string", "waitForSelector(selector) requires a string");
      break;

    case "waitForLoadState":
      // 可选状态参数
      if (args[0] != null) {
        assert(typeof args[0] === "string", "waitForLoadState(state) requires a string state");
      }
      break;

    case "setViewportSize":
      assert(
        typeof args[0] === "object" && args[0] !== null,
        "setViewportSize({ width, height }) requires an object",
      );
      break;

    // Keyboard methods
    case "insertText":
      assert(typeof args[0] === "string", "keyboard.insertText(text) requires a string");
      break;

    case "down":
    case "up":
      // Keyboard down/up take a key string
      if (args.length > 0) {
        assert(typeof args[0] === "string", `keyboard.${method}(key) requires a string key`);
      }
      break;

    // Mouse methods
    case "move":
      assert(
        typeof args[0] === "number" && typeof args[1] === "number",
        "mouse.move(x, y) requires two numbers",
      );
      break;

    case "wheel":
      assert(
        typeof args[0] === "number" && typeof args[1] === "number",
        "mouse.wheel(deltaX, deltaY) requires two numbers",
      );
      break;

    // Drag and drop
    case "dragTo":
      // dragTo takes a locator, which we can't easily validate here
      // Playwright will validate it at runtime
      break;

    // 不需要必填参数的页面方法
    case "reload":
    case "goBack":
    case "goForward":
    case "title":
    case "url":
    case "content":
    case "screenshot":
    case "close":
    case "bringToFront":
    case "waitForFunction":
      // 不传参数或使用可选参数均可
      break;

    default:
      // 未知方法；如果白名单正确，此情况不应发生
      break;
  }
}

// =============================================================================
// DATA PLACEHOLDER INTERPOLATION
// =============================================================================

/**
 * Escape a string value for safe insertion into a JavaScript string literal.
 * Handles both single and double quotes since scripts may use either.
 */
function escapeForStringLiteral(value: string): string {
  return value
    .replace(/\\/g, "\\\\") // Escape backslashes first
    .replace(/'/g, "\\'") // Escape single quotes
    .replace(/"/g, '\\"') // Escape double quotes
    .replace(/\n/g, "\\n") // Escape newlines
    .replace(/\r/g, "\\r") // Escape carriage returns
    .replace(/\t/g, "\\t"); // Escape tabs
}

/**
 * Strip inline comments from a line of code.
 * Handles // comments while preserving // inside string literals.
 *
 * Examples:
 *   - 'page.goto("https://example.com") // comment' → 'page.goto("https://example.com")'
 *   - 'page.goto("https://example.com")' → 'page.goto("https://example.com")' (URL preserved)
 *   - "page.fill('input', 'test') // fill" → "page.fill('input', 'test')"
 */
function stripInlineComments(line: string): string {
  let inString: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    // 跟踪字符串状态
    if (char === '"' || char === "'") {
      if (inString === null) {
        inString = char;
      } else if (inString === char) {
        inString = null;
      }
      continue;
    }

    // 检查 // 注释起始位置（仅限字符串外）
    if (inString === null && char === "/" && line[i + 1] === "/") {
      // 找到注释起始位置，返回其前面的内容（已去除首尾空白）
      return line.slice(0, i).trim();
    }
  }

  return line;
}

/**
 * Replace {{run.xxx}} and {{global.xxx}} placeholders in a string with values from the data objects.
 * This is done BEFORE parsing to allow dynamic values in scripts.
 *
 * @param line - 要进行插值的文本行
 * @param localValues - {{run.xxx}} 占位符的值（例如 {{run.email}}、{{run.extractedOtp}}）
 * @param globalValues - {{global.xxx}} 占位符的值（例如 {{global.email}}）
 */
function interpolatePlaceholders(
  line: string,
  localValues?: Record<string, string>,
  globalValues?: Record<string, string>,
): string {
  let result = line;

  // 替换 {{run.xxx}} 占位符
  if (localValues) {
    result = result.replace(/\{\{run\.(\w+)\}\}/g, (match) => {
      if (match in localValues) {
        return escapeForStringLiteral(localValues[match]);
      }
      return match; // Keep original if key not found
    });
  }

  // 替换 {{global.xxx}} 占位符
  if (globalValues) {
    result = result.replace(/\{\{global\.(\w+)\}\}/g, (match) => {
      if (match in globalValues) {
        return escapeForStringLiteral(globalValues[match]);
      }
      return match; // Keep original if key not found
    });
  }

  return result;
}

// =============================================================================
// GETTER RESULT LOGGING
// =============================================================================

/**
 * Format a value for logging (handles objects, arrays, strings, etc.)
 */
function formatResultForLog(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return `"${value}"`;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Log the result of a getter method call.
 */
function logGetterResult(methodPath: string, result: unknown): void {
  logger.debug(`[SecureScriptRunner] ${methodPath} → ${formatResultForLog(result)}`);
}

// =============================================================================
// 主执行函数
// =============================================================================

export interface RunSecureScriptOptions {
  page: PageInput;
  script: string;
  localValues?: Record<string, string>; // {{run.xxx}} values
  globalValues?: Record<string, string>; // {{global.xxx}} values
  expect?: Expect<{}>; // Required for expect() assertions
}

/**
 * 安全执行用户提供的 Playwright 脚本。
 *
 * 脚本会解析为 AST，并仅允许包含已获准的 Playwright 方法链。
 * 用户代码绝不会被直接求值执行。
 *
 * @example
 * await runSecureScript({
 *   page,
 *   script: 'page.getByRole("button", { name: "Save" }).click()',
 * });
 *
 * @example
 *  // 多行脚本（逐行按顺序执行）
 * await runSecureScript({
 *   page,
 *   script: `
 *     page.getByLabel("Email").fill("test@example.com")
 *     page.getByLabel("Password").fill("password123")
 *     page.getByRole("button", { name: "Submit" }).click()
 *   `,
 * });
 */
export async function runSecureScript({
  page: pageInput,
  script,
  localValues,
  globalValues,
  expect: expectFn,
}: RunSecureScriptOptions): Promise<unknown> {
  // 脚本开始时解析为当前活动页面。脚本生命周期较短，
  // 因此不按行重复解析；脚本自身打开标签页时，
  // 后续步骤会自动切换，脚本内部不会立即切换。
  const page: Page = resolvePage(pageInput);

  // 脚本上下文的变量存储
  const variables = new Map<string, unknown>();

  // 记录最后一个结果以供返回
  let lastResult: unknown = undefined;

  // 将脚本按行拆分、移除注释并过滤空行
  const lines = script
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("#"))
    .map((line) => stripInlineComments(line)) // 移除行内注释
    .filter((line) => line); // Filter out lines that became empty after stripping

  if (lines.length === 0) {
    throw new Error("[SecureScriptRunner] Script is empty");
  }

  for (const rawLine of lines) {
    // 插值占位符（{{run.xxx}} 和 {{global.xxx}}）
    const line = interpolatePlaceholders(rawLine, localValues, globalValues);

    // 移除末尾分号（DSL 中为可选）
    const cleanLine = line.replace(/;$/, "").trim();

    // 按单个 JavaScript 语句解析（支持变量声明和 await）
    let ast: AcornProgram;
    try {
      // 使用 sourceType: 'module'，以允许顶层 await
      ast = parse(cleanLine, {
        ecmaVersion: "latest",
        sourceType: "module",
      }) as AcornProgram;
    } catch (parseError: unknown) {
      throw new Error(
        `[SecureScriptRunner] Failed to parse line: "${cleanLine}"\nParse error: ${(parseError as Error).message}`,
      );
    }

    assert(ast.type === "Program", "Invalid program");
    assert(ast.body.length === 1, "Only one statement per line is allowed");

    const stmt = ast.body[0];

    // 处理变量声明：const x = await fetch(...) 或 const y = await res.json()
    if (stmt.type === "VariableDeclaration") {
      const varDecl = stmt as AcornVariableDeclaration;
      assert(varDecl.declarations.length === 1, "Only one variable per declaration");
      assert(
        varDecl.kind === "const" || varDecl.kind === "let",
        "Only const/let declarations allowed",
      );

      const declarator = varDecl.declarations[0];
      assert(declarator.id.type === "Identifier", "Variable name must be identifier");
      const varName = (declarator.id as AcornIdentifier).name;

      // 验证变量名（不能使用保留名称）
      assert(!RESERVED_VARIABLE_NAMES.has(varName), `Cannot use reserved name: ${varName}`);

      assert(declarator.init !== null, "Variable must have initializer");

      // 处理初始化表达式中的 await
      let initExpr = declarator.init;
      if (initExpr.type === "AwaitExpression") {
        initExpr = (initExpr as AcornAwaitExpression).argument;
      }

      // 检查初始化表达式是否为字面量（字符串、数字等）
      // 支持：const url = "{{run.url}}" 或 const count = 5
      if (isLiteralNode(initExpr)) {
        const literalValue = evalSafeLiteral(initExpr);
        variables.set(varName, literalValue);
        lastResult = literalValue;
        continue;
      }

      // 尝试计算表达式（new URL(...)、字符串拼接等）
      const computedExpr = parseSafeExpression(initExpr, variables);
      if (computedExpr) {
        const computedValue = evalSafeExpression(computedExpr, variables);
        variables.set(varName, computedValue);
        lastResult = computedValue;
        continue;
      }

      // 解析初始化表达式（必须是函数调用）
      const parsedInit = parseAllowedChain(initExpr, variables);

      // 执行初始化表达式并存储结果
      const result = await executeChain(parsedInit, page, variables, expectFn);
      variables.set(varName, result);
      lastResult = result;
      continue;
    }

    assert(
      stmt.type === "ExpressionStatement",
      "Only expression statements or variable declarations are allowed",
    );

    // 处理语句级 await 表达式
    let exprNode = (stmt as AcornExpressionStatement).expression;
    if (exprNode.type === "AwaitExpression") {
      exprNode = (exprNode as AcornAwaitExpression).argument;
    }

    const parsed = parseAllowedChain(exprNode, variables);

    lastResult = await executeChain(parsed, page, variables, expectFn);
  }

  return lastResult;
}

/**
 * 执行已解析的调用链并返回结果。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
async function executeChain(
  parsed: ParsedChain,
  page: Page,
  variables: Map<string, unknown>,
  expectFn?: Expect<{}>,
): Promise<unknown> {
  switch (parsed.type) {
    case "expect": {
      // 处理 expect() 断言
      assert(
        expectFn !== undefined,
        "expect() assertions require passing the 'expect' function to runSecureScript",
      );

      // 根据步骤构建定位器
      let locator: any = page;
      for (const { method, args } of parsed.locatorSteps) {
        validateMethodArgs(method, args);
        locator = locator[method](...args);
      }

      // 调用 expect(locator).assertionMethod(args) 或 expect(locator).not.assertionMethod(args)
      let expectation = (expectFn as any)(locator);
      if (parsed.negated) {
        expectation = expectation.not;
      }
      const assertion = expectation[parsed.assertionMethod](...parsed.assertionArgs);

      // 如果是 Promise（多数断言均为异步），则等待
      if (assertion instanceof Promise) {
        await assertion;
      }
      return undefined;
    }

    case "expectValue": {
      // 处理变量值断言：expect(data.url).toBe(...)
      assert(
        expectFn !== undefined,
        "expect() assertions require passing the 'expect' function to runSecureScript",
      );

      // 获取变量值
      const varValue = variables.get(parsed.variableName);
      assert(varValue !== undefined, `Variable "${parsed.variableName}" is not defined`);

      // 遍历属性路径
      let value: any = varValue;
      for (const prop of parsed.propertyPath) {
        assert(value !== null && value !== undefined, `Cannot read property "${prop}" of ${value}`);
        value = value[prop];
      }

      // 调用 expect(value).assertionMethod(args) 或 expect(value).not.assertionMethod(args)
      let expectation = (expectFn as any)(value);
      if (parsed.negated) {
        expectation = expectation.not;
      }
      const assertion = expectation[parsed.assertionMethod](...parsed.assertionArgs);

      // 如果是 Promise，则等待
      if (assertion instanceof Promise) {
        await assertion;
      }
      return undefined;
    }

    case "expectLiteral": {
      // 处理字面量值断言：expect("string").toBe(...)
      assert(
        expectFn !== undefined,
        "expect() assertions require passing the 'expect' function to runSecureScript",
      );

      // 调用 expect(literalValue).assertionMethod(args) 或 expect(literalValue).not.assertionMethod(args)
      let expectation = (expectFn as any)(parsed.literalValue);
      if (parsed.negated) {
        expectation = expectation.not;
      }
      const assertion = expectation[parsed.assertionMethod](...parsed.assertionArgs);

      // Await if it's a promise
      if (assertion instanceof Promise) {
        await assertion;
      }
      return undefined;
    }

    case "pageMethod": {
      // 处理 goto、reload 等页面级方法
      validateMethodArgs(parsed.method, parsed.args);
      const result = (page as any)[parsed.method](...parsed.args);
      const resolvedResult = result instanceof Promise ? await result : result;
      // 自动记录 getter 方法的结果
      if (GETTER_METHODS.has(parsed.method)) {
        logGetterResult(`page.${parsed.method}()`, resolvedResult);
      }
      return resolvedResult;
    }

    case "keyboard": {
      // 处理 page.keyboard.xxx() 方法
      validateMethodArgs(parsed.method, parsed.args);
      const result = (page.keyboard as any)[parsed.method](...parsed.args);
      if (result instanceof Promise) {
        return await result;
      }
      return result;
    }

    case "mouse": {
      // 处理 page.mouse.xxx() 方法
      validateMethodArgs(parsed.method, parsed.args);
      const result = (page.mouse as any)[parsed.method](...parsed.args);
      if (result instanceof Promise) {
        return await result;
      }
      return result;
    }

    case "context": {
      // 处理 context.xxx() 方法（实际执行为 page.context().xxx()）
      validateMethodArgs(parsed.method, parsed.args);
      const context = page.context();
      const result = (context as any)[parsed.method](...parsed.args);
      const resolvedResult = result instanceof Promise ? await result : result;
      // 自动记录 getter 方法的结果
      if (GETTER_METHODS.has(parsed.method)) {
        logGetterResult(`context.${parsed.method}()`, resolvedResult);
      }
      return resolvedResult;
    }

    case "browser": {
      // 处理 browser.xxx() 方法（实际执行为 page.context().browser()?.xxx()）
      validateMethodArgs(parsed.method, parsed.args);
      const browser = page.context().browser();
      assert(browser !== null, "Browser is not available");
      const result = (browser as any)[parsed.method](...parsed.args);
      const resolvedResult = result instanceof Promise ? await result : result;
      // 自动记录 getter 方法的结果
      if (GETTER_METHODS.has(parsed.method)) {
        logGetterResult(`browser.${parsed.method}()`, resolvedResult);
      }
      return resolvedResult;
    }

    case "console": {
      // 处理 console.xxx() 方法（log、warn、error、info、debug）
      const consoleMethod = (console as any)[parsed.method];
      consoleMethod(...parsed.args);
      return undefined;
    }

    case "fetch": {
      // 处理 fetch() 调用
      const fetchOptions: RequestInit = {};
      if (parsed.options?.method) {
        fetchOptions.method = parsed.options.method;
      }
      if (parsed.options?.headers) {
        fetchOptions.headers = parsed.options.headers;
      }
      if (parsed.options?.body) {
        fetchOptions.body =
          typeof parsed.options.body === "string"
            ? parsed.options.body
            : JSON.stringify(parsed.options.body);
      }

      // DNS 重绑定保护：验证解析出的 IP 未被阻止
      await validateFetchUrlResolution(parsed.url);

      const response = await fetch(parsed.url, fetchOptions);
      logger.debug(`[SecureScriptRunner] fetch(${parsed.url}) → ${response.status}`);
      return response;
    }

    case "responseMethod": {
      // 处理响应方法调用（res.json()、res.text()）
      const response = variables.get(parsed.variableName);
      assert(
        response instanceof Response,
        `Variable "${parsed.variableName}" is not a Response object`,
      );

      const result = await (response as any)[parsed.method](...parsed.args);
      logger.debug(`[SecureScriptRunner] ${parsed.variableName}.${parsed.method}() completed`);
      return result;
    }

    case "variableDeclaration": {
      // 此分支不应到达，因为变量声明已在前面处理
      // 保留此分支以确保逻辑完整
      const result = await executeChain(parsed.value, page, variables, expectFn);
      return result;
    }

    case "locator": {
      // 处理定位器链（page.getByRole().click()）
      let cur: any = page;
      const lastStep = parsed.steps[parsed.steps.length - 1];
      for (const { method, args } of parsed.steps) {
        validateMethodArgs(method, args);
        const result = cur[method](...args);
        if (result instanceof Promise) {
          cur = await result;
        } else {
          cur = result;
        }
      }
      // 自动记录 getter 方法的结果（调用链中的最后一个方法）
      if (lastStep && GETTER_METHODS.has(lastStep.method)) {
        const chainPath = parsed.steps.map((s) => `${s.method}()`).join(".");
        logGetterResult(`page.${chainPath}`, cur);
      }
      return cur;
    }

    default: {
      // 穷尽性检查，此处不应到达
      const _exhaustive: never = parsed;
      throw new Error(`Unknown chain type: ${(_exhaustive as any).type}`);
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * 验证脚本但不执行。
 * 适合保存脚本前进行预验证。
 *
 * @returns 验证通过时返回 true，无效时抛出 Error
 */
export function validateScript(script: string): boolean {
  // 跟踪已声明变量以进行验证
  const declaredVariables = new Map<string, unknown>();

  const lines = script
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("#"))
    .map((line) => stripInlineComments(line)) // 移除行内注释
    .filter((line) => line); // Filter out lines that became empty after stripping

  if (lines.length === 0) {
    throw new Error("[SecureScriptRunner] Script is empty");
  }

  for (const line of lines) {
    const cleanLine = line.replace(/;$/, "").trim();

    // 注意：验证时无法插值占位符，
    // 因为此时没有具体数据，只验证结构。
    // 使用虚拟值替换占位符以便解析。
    // 占位符已位于引号内，只需替换 {{...}} 部分。
    const lineForParsing = cleanLine
      .replace(/\{\{run\.\w+\}\}/g, "__PLACEHOLDER__")
      .replace(/\{\{global\.\w+\}\}/g, "__PLACEHOLDER__");

    let ast: AcornProgram;
    try {
      // 使用 sourceType: 'module'，以允许顶层 await
      ast = parse(lineForParsing, {
        ecmaVersion: "latest",
        sourceType: "module",
      }) as AcornProgram;
    } catch (parseError: unknown) {
      throw new Error(
        `[SecureScriptRunner] Failed to parse line: "${cleanLine}"\nParse error: ${(parseError as Error).message}`,
      );
    }

    assert(ast.type === "Program", "Invalid program");
    assert(ast.body.length === 1, "Only one statement per line is allowed");

    const stmt = ast.body[0];

    // 处理变量声明
    if (stmt.type === "VariableDeclaration") {
      const varDecl = stmt as AcornVariableDeclaration;
      assert(varDecl.declarations.length === 1, "Only one variable per declaration");
      assert(
        varDecl.kind === "const" || varDecl.kind === "let",
        "Only const/let declarations allowed",
      );

      const declarator = varDecl.declarations[0];
      assert(declarator.id.type === "Identifier", "Variable name must be identifier");
      const varName = (declarator.id as AcornIdentifier).name;

      // 验证变量名（不能使用保留名称）
      assert(!RESERVED_VARIABLE_NAMES.has(varName), `Cannot use reserved name: ${varName}`);

      assert(declarator.init !== null, "Variable must have initializer");

      // 处理初始化表达式中的 await
      let initExpr = declarator.init;
      if (initExpr.type === "AwaitExpression") {
        initExpr = (initExpr as AcornAwaitExpression).argument;
      }

      // 检查初始化表达式是否为字面量
      if (isLiteralNode(initExpr)) {
        // 验证其为安全字面量（无效时抛出错误）
        evalSafeLiteral(initExpr);
        declaredVariables.set(varName, "__PLACEHOLDER__");
        continue;
      }

      // 尝试计算表达式（验证结构但不执行）
      const computedExpr = parseSafeExpression(initExpr, declaredVariables);
      if (computedExpr) {
        declaredVariables.set(varName, "__COMPUTED_PLACEHOLDER__");
        continue;
      }

      // 解析初始化表达式（无效时抛出错误）
      parseAllowedChain(initExpr, declaredVariables);

      // 将变量标记为已声明（验证时使用占位值）
      declaredVariables.set(varName, "__PLACEHOLDER__");
      continue;
    }

    assert(
      stmt.type === "ExpressionStatement",
      "Only expression statements or variable declarations are allowed",
    );

    // 处理语句级 await 表达式
    let exprNode = (stmt as AcornExpressionStatement).expression;
    if (exprNode.type === "AwaitExpression") {
      exprNode = (exprNode as AcornAwaitExpression).argument;
    }

    // 调用链无效时抛出错误
    parseAllowedChain(exprNode, declaredVariables);
  }

  return true;
}
