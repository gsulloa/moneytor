import assert from "node:assert/strict";
import { test } from "node:test";
import { groupTextItems } from "./rows.ts";

test("agrupa ítems cercanos y separa los lejanos", () => {
  const rows = groupTextItems([
    { str: "a", x: 10, y: 701.5 },
    { str: "b", x: 50, y: 700 },
    { str: "c", x: 10, y: 697 },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].text, "a b");
  assert.equal(rows[0].y, 701.5);
  assert.equal(rows[1].text, "c");
});

test("no encadena: la tolerancia se mide contra el ancla", () => {
  const rows = groupTextItems([
    { str: "a", x: 10, y: 704 },
    { str: "b", x: 20, y: 702.5 },
    { str: "c", x: 30, y: 701 },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].text, "a b");
  assert.equal(rows[1].text, "c");
});

test("ordena celdas por x y filas por y descendente", () => {
  const rows = groupTextItems([
    { str: "abajo", x: 10, y: 100 },
    { str: "dos", x: 90, y: 500 },
    { str: "uno", x: 10, y: 500 },
  ]);
  assert.deepEqual(
    rows.map((r) => r.text),
    ["uno dos", "abajo"],
  );
  assert.deepEqual(rows[0].cells, [
    { x: 10, text: "uno" },
    { x: 90, text: "dos" },
  ]);
});

test("descarta ítems vacíos y colapsa espacios", () => {
  const rows = groupTextItems([
    { str: "   ", x: 1, y: 10 },
    { str: "", x: 2, y: 10 },
    { str: "  hola   mundo ", x: 3, y: 10 },
    { str: "x", x: Number.NaN, y: 10 },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, "hola mundo");
});

test("normaliza a NFC", () => {
  const rows = groupTextItems([{ str: "Descripción", x: 1, y: 1 }]);
  assert.equal(rows[0].text, "Descripción");
  assert.equal(rows[0].cells[0].text, "Descripción");
});

test("no muta la entrada", () => {
  const items = [
    { str: "b", x: 2, y: 1 },
    { str: "a", x: 1, y: 9 },
  ];
  groupTextItems(items);
  assert.equal(items[0].str, "b");
});
