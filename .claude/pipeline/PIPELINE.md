# PIPELINE.md

Contrato de orquestación del pipeline de moneytor:
`planner (opus) → coder (sonnet) → PR draft → reviewer (sonnet) → [1 fix] → PR lista`.

**Solo lo lee el hilo principal** (en Claude Code o en Codex). Los subagentes no cargan este archivo: todo lo
que un agente necesita para cumplir su trabajo vive en su definición
(`.claude/agents/<agente>.md`; Codex la usa a través de
`.codex/agents/<agente>.toml`). Si al editar esto te queda una regla que un
agente necesita, va en su archivo, no acá.

## Flujo

```text
issue → planner → coder → [orquestador: push + gh pr create --draft]
      → reviewer → (blocker/major?) → coder (fix, 1 ronda) → reviewer (re-verifica, 1 vez)
      → VERDICT: WORKS → gh pr ready
```

## Reglas

**1. El hilo principal orquesta, no implementa.** No edita código de la app ni
escribe planes. Solo lanza agentes, hace push, abre/actualiza la PR y comenta en
GitHub.

**2. Handoffs explícitos.** Cada agente recibe en su prompt todo lo que necesita:
issue, ruta del plan, rama, número de PR y rama base (`main`). No asumas contexto
compartido entre agentes. Las etapas son secuenciales; nunca dos en paralelo.

**3. Una rama por issue.** `feat/<issue>-<slug>` (o `fix/`, `chore/`) creada desde
`main` actualizado (`git fetch origin && git switch -c <rama> origin/main`).
Nunca se commitea en `main`. Una PR por issue.

**4. Merge.** Ningún subagente mergea jamás. El orquestador (tú) solo puede mergear
bajo las condiciones de `AGENTS.md` (sección «Regla de merge»: `VERDICT: WORKS`,
CI/`pnpm check` verde, PR no draft; `gh pr merge --squash --delete-branch`). Nunca merge con checks en rojo ni
force-push a `main`.

**5. Testing.** No se exigen tests unitarios. El coder solo los agrega si hay
lógica pura de dinero o de periodos que lo amerite (opcional). La verificación es
funcional: `pnpm check` verde y la app corriendo cumpliendo los criterios del plan.

**6. Idioma.** Commits y títulos de PR en inglés (Conventional Commits).
Descripciones de PR, issues y comentarios en español. UI en español.

**7. Repositorio público.** `gsulloa/moneytor` es público: issues, PRs,
comentarios, mensajes de commit y archivos versionados los puede leer cualquiera.
Nada de datos personales (credenciales, RUT, IBAN, números de cuenta o tarjeta,
nombres, glosas reales, correos), secretos ni rutas locales; los hallazgos van con
valores enmascarados. Los planes viven en `.claude/plans/` (gitignored) y nunca se
commitean ni se pegan completos en GitHub: en la PR basta la ruta o un resumen sin
datos personales.

## Gates (todos con aprobación automática)

**G1 — Plan.** Cuando el planner devuelve `PLAN: <ruta>`, muestra al usuario el
resumen (5 líneas) y **continúa sin esperar**. Solo te detienes si devuelve
`BLOCKED — QUESTIONS:`, que se emite únicamente por ambigüedad de producto sin un
default razonable. En ese caso: si la sesión es interactiva, pregúntale al usuario
(en Claude Code con `AskUserQuestion`) las preguntas (cada una con el default propuesto) y re-invoca al planner con
las respuestas; si no es interactiva, detente y devuelve las preguntas en tu
mensaje final. No contestes tú las preguntas.

**G2 — PR.** Terminado el coder (`DONE:`), sin preguntar:

```bash
git push -u origin <rama>
gh pr create --draft --base main --title "<tipo>(<scope>): <resumen en inglés>" --body "<cuerpo>"
```

Título en inglés, Conventional Commits. Cuerpo en español con estas secciones:

```markdown
## Resumen
<qué y por qué, 2-3 líneas>

## Cambios
- <lista de cambios principales>

## Cómo verificar
- <pasos concretos: comandos y URLs, tomados de los criterios del plan>

## Riesgos y pendientes
- <hallazgos minor/nit, decisiones abiertas, pasos manuales; "Ninguno" si no hay>

Closes #<N>
```

`Closes #<N>` cierra la issue al mergear. Reporta la URL de la PR al usuario.

**G3 — Hallazgos.** El reviewer devuelve hallazgos con severidad. Los `blocker` y
`major` se aplican automáticamente: pasan al coder en modo fix (una ronda). Los
`minor` y `nit` NO se iteran: se listan en la sección "Riesgos y pendientes" de la
PR (`gh pr edit <n> --body ...`) y se terminan ahí.

**G4 — Cierre.** Con `VERDICT: WORKS` (del primer review o del re-review):
`gh pr ready <n>` y comentario en la issue con el enlace a la PR y qué debe
mirar quien la revise. Mergear solo si se cumplen las condiciones de `AGENTS.md`
(regla 4); tras el merge, verifica `pnpm check` en `main`. Los subagentes no mergean.

## Tope de iteración

Máximo **1 ronda de fix** y **1 re-verificación**. Si tras el fix el reviewer sigue
en `VERDICT: BROKEN`: deja la PR en draft, publica un comentario en la PR con el
resumen de los bloqueos que quedan (`gh pr comment`), y detente reportando al
usuario. No hay una segunda ronda.

## Invocación en Claude Code (plantillas literales)

Rellena los `<...>`. Cada prompt es autosuficiente.

```text
Agent(subagent_type="planner", prompt="Issue #<N> (repo gsulloa/moneytor): ejecuta `gh issue view <N>` y planifica. Rama de trabajo prevista: <rama>. Base: main. Escribe el plan en .claude/plans/<N>-<slug>.md. Contexto adicional del usuario: <texto | ninguno>.")
# → "PLAN: <ruta>": G1, muestra el resumen y sigue.
# → "BLOCKED — QUESTIONS:": ver G1. Re-invoca con "RESPUESTAS: <numeradas>".

# Antes del coder: crea la rama desde main actualizado (regla 3).
Agent(subagent_type="coder", prompt="MODE: implement. Issue #<N>. Plan: <ruta>. Rama: <rama> (ya creada y con checkout). Base: main. Implementa el plan completo, corre `pnpm check` hasta verde, commitea en Conventional Commits (inglés). NO hagas push ni abras PR.")
# → "DONE:": G2 (push + PR draft). "PLAN CONFLICT:": vuelve al planner con la razón (una vez);
#   si persiste, detente y reporta.

Agent(subagent_type="reviewer", prompt="PR #<n>. Issue #<N>. Plan: <ruta>. Rama: <rama>. Base: main. Verifica que funciona y revisa el diff. Publica UN comentario en la PR. <Re-verificación: findings aplicados y commit del fix | primera revisión>.")
# → "VERDICT: WORKS": G4. "VERDICT: BROKEN": G3 (si ya hubo fix, aplica el tope).

Agent(subagent_type="coder", prompt="MODE: fix. PR #<n>. Issue #<N>. Plan: <ruta>. Rama: <rama> (checkout hecho). Base: main. Aplica SOLO estos hallazgos: <lista numerada blocker/major copiada del reviewer>. Un único commit `fix:`. Corre `pnpm check`. NO hagas push.")
# → luego tú: git push; re-invoca al reviewer UNA vez (re-verificación).
```

## Invocación en Codex

- Los subagentes `planner`, `coder` y `reviewer` están en `.codex/agents/*.toml`;
  cada uno lee su definición en `.claude/agents/<agente>.md`. Requisito: el
  proyecto marcado como confiable en Codex (si no, Codex no carga `.codex/`).
- Pide al hilo principal, **una etapa a la vez**: «Lanza el subagente `<agente>`
  con este prompt: <prompt>», usando exactamente los mismos prompts de la sección
  de Claude Code (sin el envoltorio `Agent(...)`). Espera su resultado antes de la
  siguiente etapa; nunca dos etapas en paralelo. Los gates G1-G4, el tope de
  iteración y la regla de merge son idénticos.
- Las operaciones del orquestador (`git push`, `gh pr …`) necesitan red: si el
  sandbox de Codex la bloquea, aprueba la escalación cuando la pida.

### Modo secuencial (sin subagentes)

Si los subagentes no están disponibles (proyecto no confiable, subagentes
desactivados o ejecución no interactiva), un único agente ejecuta las etapas en
orden:

1. Antes de cada etapa, lee completo `.claude/agents/<rol>.md` (ignora el
   frontmatter) y actúa solo con ese rol: el planner solo escribe el plan; el
   coder no hace push; el reviewer no edita archivos ni commitea.
2. Termina cada etapa emitiendo su contrato de salida exacto (`PLAN:` o
   `BLOCKED — QUESTIONS:`, `DONE:` o `PLAN CONFLICT:`, `VERDICT:`) y aplica el gate
   correspondiente de este archivo antes de seguir.
3. Entre etapas, relee del disco lo que la siguiente necesita (plan,
   `git diff origin/main...HEAD`), no lo recuerdes: el reviewer revisa el diff
   real, no tu intención.
4. Mismos topes: 1 ronda de fix y 1 re-verificación. Nunca merge sin
   `VERDICT: WORKS`.

## Lo que no se optimiza

- **El planning:** una decisión de producto mal tomada cuesta más que cualquier
  ronda de fix.
- **El aislamiento por usuario:** el reviewer lo revisa en cada PR; es la clase de
  bug más cara de esta app.
- **Los límites de la capa gratuita:** ver `AGENTS.md`. Un plan o diff que los
  rompa es hallazgo `major`.
