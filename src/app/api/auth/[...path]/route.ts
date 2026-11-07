import { getAuth } from "@/server/neon-auth";

type Ctx = RouteContext<"/api/auth/[...path]">;

let _handlers: ReturnType<ReturnType<typeof getAuth>["handler"]> | undefined;
function handlers() {
  return (_handlers ??= getAuth().handler());
}

export function GET(request: Request, ctx: Ctx) {
  return handlers().GET(request, ctx);
}
export function POST(request: Request, ctx: Ctx) {
  return handlers().POST(request, ctx);
}
export function PUT(request: Request, ctx: Ctx) {
  return handlers().PUT(request, ctx);
}
export function PATCH(request: Request, ctx: Ctx) {
  return handlers().PATCH(request, ctx);
}
export function DELETE(request: Request, ctx: Ctx) {
  return handlers().DELETE(request, ctx);
}
