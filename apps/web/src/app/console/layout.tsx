import { redirect } from "next/navigation";
import { getCurrentProfile } from "../../lib/auth";

const CONSOLE_ROLES = new Set(["a2_management", "super_admin", "finance"]);

export default async function ConsoleLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (!CONSOLE_ROLES.has(profile.role)) redirect("/");

  return <>{children}</>;
}
