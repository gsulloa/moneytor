import { Dialog } from "@base-ui/react/dialog";
import type { QuickEntryPayload } from "@/lib/quick-entry";

/** Handle compartido: los triggers (botones −/+, íconos) abren el sheet con un payload. */
export const quickEntryHandle = Dialog.createHandle<QuickEntryPayload>();
