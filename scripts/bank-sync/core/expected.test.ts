import assert from "node:assert/strict";
import { test } from "node:test";
import { findMissingLinked, missingLinkedWarning } from "./expected.ts";
import type { ExternalAccount } from "./provider.ts";

const ext = (ref: string): ExternalAccount => ({
  ref,
  name: ref,
  kind: "checking",
  currency: "CLP",
});

test("ref enlazada no descubierta: aviso con nombre y ref", () => {
  const missing = findMissingLinked(
    [ext("falabella:cc:3680")],
    [
      { externalRef: "falabella:cc:3680", accountName: "Cuenta Corriente", archived: false },
      { externalRef: "falabella:cmr:1599", accountName: "CMR Mastercard Elite 1599", archived: false },
    ],
  );
  assert.deepEqual(missing, [{ ref: "falabella:cmr:1599", accountName: "CMR Mastercard Elite 1599" }]);
  const w = missingLinkedWarning(missing[0]);
  assert.match(w, /No se encontró «CMR Mastercard Elite 1599»/);
  assert.match(w, /que está enlazada/);
  assert.match(w, /no se sincronizaron/);
});

test("ref sin enlace o enlace archivado: no hay aviso", () => {
  assert.deepEqual(findMissingLinked([ext("a")], []), []);
  assert.deepEqual(
    findMissingLinked([ext("a")], [{ externalRef: "b", accountName: "B", archived: true }]),
    [],
  );
});

test("todo descubierto: nada falta", () => {
  assert.deepEqual(
    findMissingLinked([ext("a"), ext("b")], [{ externalRef: "a", accountName: "A", archived: false }]),
    [],
  );
});
