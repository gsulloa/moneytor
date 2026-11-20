import { CopyCheck } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { DUPLICATES_PATH, DUPLICATE_GROUPS_SHOWN } from "@/lib/duplicates";
import { requireUser } from "@/server/auth";
import { getDuplicateGroups } from "@/server/duplicates";

export function DuplicatesLinkBase({ count }: { count: number | null }) {
  return (
    <Link href={DUPLICATES_PATH} className={buttonVariants({ variant: "outline", size: "sm" })}>
      <CopyCheck aria-hidden="true" /> Duplicados
      {count && count > 0 ? (
        <Badge variant="destructive">
          {count >= DUPLICATE_GROUPS_SHOWN ? `${DUPLICATE_GROUPS_SHOWN}+` : count}
        </Badge>
      ) : null}
    </Link>
  );
}

/** Botón con badge. Paginando (`?cursor`) no consulta; un error nunca rompe la página. */
export async function DuplicatesLink({
  searchParams,
}: Pick<PageProps<"/movimientos">, "searchParams">) {
  if ((await searchParams).cursor) return <DuplicatesLinkBase count={null} />;
  const userId = await requireUser();
  let count: number | null = null;
  try {
    count = (await getDuplicateGroups(userId)).total;
  } catch (e) {
    console.error(e);
  }
  return <DuplicatesLinkBase count={count} />;
}
