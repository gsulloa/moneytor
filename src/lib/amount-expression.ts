// Calculadora del ingreso rápido (MT-12): suma y resta de montos es-CL en unidades menores.
// Puro y sin float: cada operando pasa por `parseMoneyInput` y se acumula en bigint.
import { currencyExponent, parseMoneyInput, type CurrencyCode } from "./money.ts";

export const AMOUNT_EXPRESSION_MAX_LENGTH = 40;
export const EXPRESSION_ERRORS = {
  empty: "Ingresa un monto.",
  invalid: "Expresión inválida.",
  notPositive: "El monto debe ser mayor a 0.",
  tooLarge: "Monto demasiado grande.",
} as const;

export type AmountExpressionResult = { ok: true; minor: number } | { ok: false; error: string };
export type AmountKey =
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | ","
  | "+"
  | "-"
  | "backspace";

const MINUS = "−";

/** Evalúa `operando (op operando)*` con op en `+`, `-`, `−`. Estricta: lo incompleto es inválido. */
export function evaluateAmountExpression(expression: string, currency: CurrencyCode): AmountExpressionResult {
  const s = expression.replace(/\s+/g, "").replace(/−/g, "-");
  if (s === "") return { ok: false, error: EXPRESSION_ERRORS.empty };

  const parts = s.split(/([+-])/);
  if (parts.some((p, i) => i % 2 === 0 && p === "")) {
    return { ok: false, error: EXPRESSION_ERRORS.invalid };
  }

  const max = BigInt(Number.MAX_SAFE_INTEGER);
  let total = BigInt(0);
  let sign = 1;
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      sign = parts[i] === "-" ? -1 : 1;
      continue;
    }
    const r = parseMoneyInput(parts[i], currency);
    if (!r.ok) return { ok: false, error: r.error };
    total = sign === 1 ? total + BigInt(r.minor) : total - BigInt(r.minor);
    if (total > max || total < -max) return { ok: false, error: EXPRESSION_ERRORS.tooLarge };
  }

  if (total <= BigInt(0)) return { ok: false, error: EXPRESSION_ERRORS.notPositive };
  return { ok: true, minor: Number(total) };
}

/** Quita operadores y comas finales: `1500+` → `1500`, `12,` → `12`. */
export function trimIncompleteExpression(expression: string): string {
  return expression.replace(/[+\-−,]+$/, "");
}

function currentOperand(expression: string): string {
  const idx = Math.max(expression.lastIndexOf("+"), expression.lastIndexOf("-"));
  return expression.slice(idx + 1);
}

/** Aplica una tecla a la expresión (como cadena de teclas crudas: dígitos, `,`, `+`, `-`). */
export function applyAmountKey(expression: string, key: AmountKey, currency: CurrencyCode): string {
  if (key === "backspace") return expression.slice(0, -1);
  if (expression.length >= AMOUNT_EXPRESSION_MAX_LENGTH) return expression;

  const operand = currentOperand(expression);
  const exp = currencyExponent(currency);

  if (key === ",") {
    if (exp === 0 || operand.includes(",")) return expression;
    return operand === "" ? `${expression}0,` : `${expression},`;
  }

  if (key === "+" || key === "-") {
    if (expression === "") return expression;
    let base = expression;
    if (base.endsWith(",")) base = base.slice(0, -1);
    const last = base.slice(-1);
    if (last === "+" || last === "-") base = base.slice(0, -1);
    return base + key;
  }

  // dígito
  if (operand === "0") return expression.slice(0, -1) + key;
  const comma = operand.indexOf(",");
  if (comma !== -1 && operand.length - comma - 1 >= exp) return expression;
  return expression + key;
}

function formatOperand(operand: string): string {
  const comma = operand.indexOf(",");
  const int = comma === -1 ? operand : operand.slice(0, comma);
  const rest = comma === -1 ? "" : operand.slice(comma);
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + rest;
}

/** Para la línea de la expresión: `1500+300` → `1.500 + 300`. */
export function formatAmountExpression(expression: string): string {
  return expression
    .split(/([+-])/)
    .map((p, i) => (i % 2 === 1 ? (p === "+" ? " + " : ` ${MINUS} `) : formatOperand(p)))
    .join("");
}

export function expressionHasOperator(expression: string): boolean {
  return /[+\-−]/.test(expression);
}
