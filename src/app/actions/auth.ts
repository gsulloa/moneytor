"use server";

import { redirect } from "next/navigation";
import { getAuth } from "@/server/neon-auth";

export async function signOutAction(): Promise<void> {
  await getAuth().signOut();
  redirect("/auth/sign-in");
}
