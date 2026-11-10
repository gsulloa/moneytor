// Reglas por defecto del importador web (copia literal de scripts/bank-sync/rules.example.json; un test exige que sean iguales).
import { parseRules } from "./categorize.ts";
import type { SyncRule } from "./categorize.ts";

export const DEFAULT_RULES_CONFIG = {
  rules: [
    { pattern: "UBER EATS|RAPPI|PEDIDOSYA|SUSHI|JUMBO|LIDER|UNIMARC|TOTTUS|SANTA ISABEL", category: "Comida" },
    { pattern: "UBER TRIP|CABIFY|\\bDIDI\\b|COSTANERA|AUTOPISTA|\\bTAG\\b|COPEC|SHELL|PETROBRAS|RED MOVILIDAD", category: "Transporte" },
    { pattern: "NETFLIX|SPOTIFY|YOUTUBE|GOOGLE PLAY|APPLE\\.COM|ITUNES|CINE|HOYTS", category: "Ocio" },
    { pattern: "FARMACIA|CRUZ VERDE|SALCOBRAND|AHUMADA|CLINICA", category: "Salud" },
    { pattern: "REMUNERACION|SUELDO", category: "Sueldo", kind: "income" },
    { pattern: "MERCADONA|CARREFOUR|LIDL|\\bDIA\\b|CONSUM|ALCAMPO", category: "Comida" },
    { pattern: "RENFE|\\bMETRO\\b|\\bEMT\\b|\\bFGV\\b|CABIFY|\\bUBER\\b|\\bBOLT\\b|REPSOL|CEPSA", category: "Transporte" },
    { pattern: "IBERDROLA|ENDESA|NATURGY|VODAFONE|MOVISTAR|ORANGE|\\bDIGI\\b", category: "Vivienda" },
    { pattern: "\\bTGSS\\b|SEGURIDAD SOCIAL|AUTONOMOS|\\bIRPF\\b|\\bAEAT\\b|HACIENDA|IMPUESTO", category: "Impuestos y cotizaciones" },
    { pattern: "FARMACIA", category: "Salud" },
    { pattern: "NETFLIX|SPOTIFY|\\bHBO\\b|DISNEY", category: "Ocio" },
  ],
  fx: {
    "CLP/USD": { min: 700, max: 1300 },
    "CLP/EUR": { min: 750, max: 1450 },
    "EUR/USD": { min: 0.8, max: 1.3 },
  },
};

function build(): SyncRule[] {
  const parsed = parseRules(JSON.stringify(DEFAULT_RULES_CONFIG));
  if (!parsed.ok) throw new Error("Reglas por defecto inválidas.");
  return parsed.rules;
}

export const DEFAULT_SYNC_RULES: SyncRule[] = build();
