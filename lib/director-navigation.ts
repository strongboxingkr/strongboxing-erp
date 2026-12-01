const sharedPages: Readonly<Record<string, string>> = {
  "/mobile-branch": "/director-dashboard",
  "/mobile-owner": "/director-dashboard",
  "/owner-branch": "/director-dashboard",
  "/mobile-members": "/members",
  "/mobile-member-detail": "/member-detail",
  "/mobile-attendance": "/attendance",
  "/mobile-payments": "/payments",
  "/mobile-crm": "/crm",
  "/mobile-monthly-sales": "/sales",
};

export function usesSharedBranchPages(role: string | undefined): boolean {
  return role === "DIRECTOR" || role === "COACH";
}

export function getSharedDirectorPage(path: string): string | undefined {
  return Object.hasOwn(sharedPages, path) ? sharedPages[path] : undefined;
}
