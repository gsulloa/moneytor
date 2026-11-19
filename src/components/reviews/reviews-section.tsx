import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { REVIEWS_PATH } from "@/lib/sync-reviews";
import { decodeCursor, encodeCursor } from "@/lib/transactions";
import { requireUser } from "@/server/auth";
import { getReviewInboxData } from "@/server/sync-reviews";
import { ReviewInbox } from "./review-inbox";

export async function ReviewsSection({
  searchParams,
}: Pick<PageProps<"/movimientos/por-revisar">, "searchParams">) {
  const userId = await requireUser();
  const raw = (await searchParams).cursor;
  const cursor = decodeCursor(Array.isArray(raw) ? raw[0] : raw);
  const data = await getReviewInboxData(userId, cursor);

  if (data.items.length === 0) {
    const allDone = data.total === 0;
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
          <p>
            {allDone
              ? "No tienes movimientos por revisar. Todo al día."
              : "No hay más en esta página."}
          </p>
          <Link
            href={allDone ? "/movimientos" : REVIEWS_PATH}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            {allDone ? "Ir a Movimientos" : "Volver a los más recientes"}
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <ReviewInbox
        items={data.items}
        accounts={data.accounts}
        categories={data.categories}
        total={data.total}
      />
      <div className="flex justify-between">
        {cursor ? (
          <Link href={REVIEWS_PATH} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Volver a los más recientes
          </Link>
        ) : (
          <span />
        )}
        {data.nextCursor ? (
          <Link
            href={`${REVIEWS_PATH}?cursor=${encodeCursor(data.nextCursor)}`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Ver más antiguos
          </Link>
        ) : null}
      </div>
    </div>
  );
}
