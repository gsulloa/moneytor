import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { buildInboxHref, parseInboxSearchParams } from "@/lib/categorize-inbox";
import { requireUser } from "@/server/auth";
import { getCategorizeInboxData } from "@/server/categorize-inbox";
import { CategorizeInbox } from "./categorize-inbox";
import { ReversalProposals } from "./reversal-proposals";

export async function CategorizeSection({
  searchParams,
}: Pick<PageProps<"/movimientos/por-categorizar">, "searchParams">) {
  const userId = await requireUser();
  const { cursor } = parseInboxSearchParams(await searchParams);
  const data = await getCategorizeInboxData(userId, cursor);

  const proposals =
    data.reversalProposals.length > 0 ? (
      <ReversalProposals proposals={data.reversalProposals} total={data.reversalProposalCount} />
    ) : null;

  if (data.items.length === 0) {
    const allDone = data.pendingCount === 0;
    return (
      <div className="flex flex-col gap-3">
        {proposals}
      <Card>
        <CardContent className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
          <p>
            {allDone
              ? "No tienes movimientos por categorizar. Todo al día."
              : "No hay más pendientes en esta página."}
          </p>
          <Link
            href={allDone ? "/movimientos" : buildInboxHref()}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            {allDone ? "Ir a Movimientos" : "Volver a los más recientes"}
          </Link>
        </CardContent>
      </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {proposals}
      <CategorizeInbox
        items={data.items}
        groups={data.groups}
        pendingCount={data.pendingCount}
        categories={data.pickerCategories}
      />
      <div className="flex justify-between">
        {cursor ? (
          <Link href={buildInboxHref()} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Volver a los más recientes
          </Link>
        ) : (
          <span />
        )}
        {data.nextCursor ? (
          <Link
            href={buildInboxHref(data.nextCursor)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Ver más antiguos
          </Link>
        ) : null}
      </div>
    </div>
  );
}
