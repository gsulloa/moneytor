@AGENTS.md

## Pipeline de agentes (Claude Code)

Las reglas comunes del pipeline están en `AGENTS.md` y `.claude/pipeline/PIPELINE.md`.
En Claude Code cada rol es un subagente de `.claude/agents/`:

| Etapa | Agente | Modelo |
|---|---|---|
| 1. Plan | `planner` | opus |
| 2. Implementación | `coder` | sonnet |
| 3. PR draft | orquestador (push + `gh pr create --draft`) | — |
| 4. Verificación y review | `reviewer` | sonnet |
| 5. Fix (máx. 1 ronda) | `coder` en modo fix, luego `reviewer` re-verifica una vez | sonnet |

### Cómo lanzar agentes

- Toda tarea se ejecuta con subagentes. Planeación y exploración usan el último
  modelo de Opus; implementación, review y fixes usan Sonnet (como en la tabla).
- Si el usuario pide "lanzar agentes" para issues: un agente por issue, en segundo
  plano, con `isolation: worktree` cuando corren varios en paralelo. Cada agente
  sigue `CLAUDE.md` (con `AGENTS.md`) y `PIPELINE.md` completos (plan → código → PR draft → review →
  máx. 1 fix → ready).
  - Por defecto, salvo que el usuario diga otra cosa: agentes Opus con esfuerzo medio
    cuando pide orquestar agentes, y modo bypass permissions.
  - "Con las mismas reglas de hasta ahora" significa exactamente esta sección,
    «Pipeline de agentes» de `AGENTS.md`, Seguridad y Bancos.
- El handoff a cada agente debe ser explícito: número de issue, nombre de rama, ruta
  del plan, número de PR. Los agentes no comparten contexto.
