// Efecto lateral: fija PLAYWRIGHT_BROWSERS_PATH antes de que se cargue Playwright, que lee la
// variable una sola vez al evaluar el módulo. Debe ser el PRIMER import de cada CLI que use Playwright.
import { homedir } from "node:os";
import { applyBrowsersPath } from "./browsers-path.ts";

applyBrowsersPath(process.env, homedir());
