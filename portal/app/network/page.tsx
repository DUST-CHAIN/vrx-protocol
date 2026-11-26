"use client";

//  unify: /network is now the "Directory" SECTION of the owner control center (/root).
// This thin redirect keeps old bookmarks/links working.

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function NetworkRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/root?section=directory");
  }, [router]);
  return null;
}
