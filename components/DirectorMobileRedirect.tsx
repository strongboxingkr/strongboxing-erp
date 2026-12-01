"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { getSavedUser } from "@/lib/api";
import { getSharedDirectorPage, usesSharedBranchPages } from "@/lib/director-navigation";

export default function DirectorMobileRedirect({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const sharedPage = getSharedDirectorPage(pathname);
  const [checkedPath, setCheckedPath] = useState("");

  useEffect(() => {
    if (!sharedPage) return;
    if (usesSharedBranchPages(getSavedUser()?.role)) {
      window.location.replace(sharedPage + window.location.search);
      return;
    }
    setCheckedPath(pathname);
  }, [pathname, sharedPage]);

  return !sharedPage || checkedPath === pathname ? children : null;
}
